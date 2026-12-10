use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use harness_core::bridge::BridgeError;
use harness_core::engine::pipeline::PipelineError;
use harness_core::engine::reply::ReplyError;
use harness_core::store::StoreError;
use harness_core::xlab::RefreshError;
use harness_core::xlab::publish::PublishError;
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Publish(#[from] PublishError),
    #[error(transparent)]
    Bridge(#[from] BridgeError),
    #[error(transparent)]
    Engine(#[from] PipelineError),
    #[error(transparent)]
    Reply(#[from] ReplyError),
    #[error(transparent)]
    Refresh(#[from] RefreshError),
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = match &self {
            Self::Store(
                StoreError::UnknownSession(_)
                | StoreError::UnknownDraft(_)
                | StoreError::UnknownRule(_),
            )
            | Self::Engine(PipelineError::NothingToDo | PipelineError::EmptyStory(_))
            | Self::Reply(ReplyError::PostMissing) => StatusCode::NOT_FOUND,
            Self::Store(StoreError::DraftState { .. } | StoreError::Protected(_)) => {
                StatusCode::CONFLICT
            }
            Self::Store(StoreError::Invalid(_))
            | Self::Publish(PublishError::TooLong { .. } | PublishError::NoXSource)
            | Self::Reply(ReplyError::NotAPost(_)) => StatusCode::UNPROCESSABLE_ENTITY,
            Self::Reply(_)
            | Self::Refresh(RefreshError::Bridge(_))
            | Self::Bridge(_)
            | Self::Engine(PipelineError::Write(_) | PipelineError::Review(_)) => {
                StatusCode::BAD_GATEWAY
            }
            Self::Store(_)
            | Self::Publish(_)
            | Self::Refresh(RefreshError::Store(_))
            | Self::Engine(PipelineError::Store(_)) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        if status.is_server_error() {
            tracing::error!(error = %self, "request failed");
        }
        (status, Json(json!({ "error": self.to_string() }))).into_response()
    }
}
