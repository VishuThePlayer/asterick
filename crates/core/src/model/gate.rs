//! One model at a time on one GPU. Every caller (engine, learning, chat, replies) goes through
//! this gate, which runs a single generation at once and leaves a pause after each, so
//! back-to-back work cannot overheat a laptop GPU.

use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};
use std::time::Duration;

use async_trait::async_trait;
use futures_util::Stream;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::Instant;

use super::{ChatEvent, ChatRequest, ChatStream, ModelClient, ModelError};

pub struct GatedModel {
    inner: Arc<dyn ModelClient>,
    permit: Arc<Semaphore>,
    pause: Duration,
    /// When the last generation finished; the next one waits until `pause` after it.
    finished: Arc<Mutex<Option<Instant>>>,
}

impl GatedModel {
    #[must_use]
    pub fn new(inner: Arc<dyn ModelClient>, pause: Duration) -> Self {
        Self {
            inner,
            permit: Arc::new(Semaphore::new(1)),
            pause,
            finished: Arc::new(Mutex::new(None)),
        }
    }
}

#[async_trait]
impl ModelClient for GatedModel {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        let permit = Arc::clone(&self.permit)
            .acquire_owned()
            .await
            .map_err(|_| ModelError::Stream("model gate closed".into()))?;
        let last = *self.finished.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(last) = last {
            tokio::time::sleep_until(last + self.pause).await;
        }
        let stream = self.inner.chat(request).await?;
        Ok(Box::pin(Held {
            stream,
            _permit: permit,
            finished: Arc::clone(&self.finished),
        }))
    }
}

/// Keeps the gate closed until the reply has been read to the end or dropped.
struct Held {
    stream: ChatStream,
    _permit: OwnedSemaphorePermit,
    finished: Arc<Mutex<Option<Instant>>>,
}

impl Stream for Held {
    type Item = Result<ChatEvent, ModelError>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.stream.as_mut().poll_next(context)
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        *self.finished.lock().unwrap_or_else(PoisonError::into_inner) = Some(Instant::now());
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use futures_util::{StreamExt, stream};

    use super::*;
    use crate::model::{FinishReason, Message};

    /// Counts how many replies are being generated at once.
    struct Busy {
        running: Arc<AtomicUsize>,
        peak: Arc<AtomicUsize>,
    }

    #[async_trait]
    impl ModelClient for Busy {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let now = self.running.fetch_add(1, Ordering::SeqCst) + 1;
            self.peak.fetch_max(now, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(20)).await;
            self.running.fetch_sub(1, Ordering::SeqCst);
            let done = ChatEvent::Done {
                finish: FinishReason::Stop,
                usage: None,
            };
            Ok(Box::pin(stream::iter([Ok(done)])))
        }
    }

    #[tokio::test]
    async fn concurrent_callers_take_turns() {
        let peak = Arc::new(AtomicUsize::new(0));
        let busy = Busy {
            running: Arc::new(AtomicUsize::new(0)),
            peak: Arc::clone(&peak),
        };
        let gate = Arc::new(GatedModel::new(Arc::new(busy), Duration::from_millis(5)));
        let calls = (0..4).map(|_| {
            let gate = Arc::clone(&gate);
            tokio::spawn(async move {
                let messages = [Message::User {
                    content: "hi".into(),
                }];
                let request = ChatRequest {
                    messages: &messages,
                    tools: &[],
                    max_tokens: 1,
                    json: false,
                };
                let mut stream = gate.chat(request).await.unwrap();
                while stream.next().await.is_some() {}
            })
        });
        for call in calls.collect::<Vec<_>>() {
            call.await.unwrap();
        }
        assert_eq!(peak.load(Ordering::SeqCst), 1);
    }
}
