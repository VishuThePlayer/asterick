use asterick_core::bridge::BridgeError;
use asterick_core::engine::pipeline::PipelineError;
use asterick_core::engine::reply::ReplyError;
use asterick_core::projects::ProjectError;
use asterick_core::store::StoreError;
use asterick_core::tasks::CancelError;
use asterick_core::xlab::checker::RehearseError;
use asterick_core::xlab::publish::PublishError;
use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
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
    Project(#[from] ProjectError),
    #[error(transparent)]
    Task(#[from] CancelError),
    /// A task that ran while the request waited for it, and failed.
    #[error("{0}")]
    TaskFailed(String),
    /// The request is fine but the state of things forbids it.
    #[error("{0}")]
    Conflict(String),
    /// A chat with a turn or a draw running cannot be deleted: `drawing` or `answering`.
    #[error("{}", busy_words(.0))]
    Busy(&'static str),
}

/// What a refused delete says, as a sentence with its way out.
fn busy_words(what: &str) -> &'static str {
    if what == "drawing" {
        "Drawing a picture. Stop it to delete this chat."
    } else {
        "Still answering. Stop it to delete this chat."
    }
}

impl From<RehearseError> for ApiError {
    fn from(error: RehearseError) -> Self {
        match error {
            RehearseError::Bridge(error) => Self::Bridge(error),
            RehearseError::Store(error) => Self::Store(error),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match &self {
            // The page shows Restore (in the trash) or that it is gone for good.
            Self::Store(StoreError::Gone(gone)) => {
                let body = json!({
                    "code": gone.code,
                    "error": self.to_string(),
                    "session": gone.session,
                    "title": gone.title,
                    "deleted_at": gone.deleted_at,
                    "purge_at": gone.purge_at,
                });
                return (StatusCode::GONE, Json(body)).into_response();
            }
            Self::Busy(what) => {
                let body = json!({ "code": "busy", "what": what, "error": self.to_string() });
                return (StatusCode::CONFLICT, Json(body)).into_response();
            }
            _ => {}
        }
        let status = match &self {
            Self::Store(
                StoreError::UnknownSession(_)
                | StoreError::UnknownDraft(_)
                | StoreError::UnknownRule(_)
                | StoreError::Missing(_),
            )
            | Self::Engine(PipelineError::NothingToDo | PipelineError::EmptyStory(_))
            | Self::Reply(ReplyError::PostMissing)
            | Self::Task(CancelError::Unknown(_)) => StatusCode::NOT_FOUND,
            Self::Store(
                StoreError::DraftState { .. } | StoreError::Protected(_) | StoreError::Posting(_),
            )
            | Self::Task(CancelError::Over(_) | CancelError::NotCancellable)
            | Self::Conflict(_)
            | Self::Busy(_) => StatusCode::CONFLICT,
            Self::Store(StoreError::Gone(_)) => StatusCode::GONE,
            Self::Store(StoreError::Invalid(_))
            | Self::Publish(PublishError::TooLong { .. } | PublishError::NoXSource)
            | Self::Engine(
                PipelineError::NotAnXPost(_) | PipelineError::Store(StoreError::Invalid(_)),
            )
            | Self::Project(
                ProjectError::NotARepo(_)
                | ProjectError::NoRepo
                | ProjectError::Store(StoreError::Invalid(_)),
            )
            | Self::Reply(ReplyError::NotAPost(_)) => StatusCode::UNPROCESSABLE_ENTITY,
            Self::Bridge(BridgeError::OverBudget(_))
            | Self::Reply(ReplyError::Bridge(BridgeError::OverBudget(_))) => {
                StatusCode::TOO_MANY_REQUESTS
            }
            Self::Reply(_)
            | Self::Project(ProjectError::Git(_))
            | Self::TaskFailed(_)
            | Self::Bridge(_)
            | Self::Engine(PipelineError::Write(_) | PipelineError::Review(_)) => {
                StatusCode::BAD_GATEWAY
            }
            Self::Store(_)
            | Self::Project(ProjectError::Store(_))
            | Self::Publish(_)
            | Self::Task(CancelError::Store(_))
            | Self::Engine(PipelineError::Store(_)) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        if status.is_server_error() {
            tracing::error!(error = %self, "request failed");
        }
        (status, Json(json!({ "error": self.to_string() }))).into_response()
    }
}
