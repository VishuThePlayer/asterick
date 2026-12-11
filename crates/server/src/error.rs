use asterick_core::bridge::BridgeError;
use asterick_core::engine::pipeline::PipelineError;
use asterick_core::engine::reply::ReplyError;
use asterick_core::projects::ProjectError;
use asterick_core::store::StoreError;
use asterick_core::xlab::RefreshError;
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
    Refresh(#[from] RefreshError),
    #[error(transparent)]
    Project(#[from] ProjectError),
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
        let status = match &self {
            Self::Store(
                StoreError::UnknownSession(_)
                | StoreError::UnknownDraft(_)
                | StoreError::UnknownRule(_),
            )
            | Self::Engine(PipelineError::NothingToDo | PipelineError::EmptyStory(_))
            | Self::Reply(ReplyError::PostMissing) => StatusCode::NOT_FOUND,
            Self::Store(
                StoreError::DraftState { .. } | StoreError::Protected(_) | StoreError::Posting(_),
            ) => StatusCode::CONFLICT,
            Self::Store(StoreError::Invalid(_))
            | Self::Publish(PublishError::TooLong { .. } | PublishError::NoXSource)
            | Self::Engine(
                PipelineError::NotAnXPost(_) | PipelineError::Store(StoreError::Invalid(_)),
            )
            | Self::Project(ProjectError::NotARepo(_) | ProjectError::NoRepo)
            | Self::Reply(ReplyError::NotAPost(_)) => StatusCode::UNPROCESSABLE_ENTITY,
            Self::Bridge(BridgeError::OverBudget(_))
            | Self::Refresh(RefreshError::Bridge(BridgeError::OverBudget(_)))
            | Self::Reply(ReplyError::Bridge(BridgeError::OverBudget(_))) => {
                StatusCode::TOO_MANY_REQUESTS
            }
            Self::Reply(_)
            | Self::Project(ProjectError::Git(_))
            | Self::Refresh(RefreshError::Bridge(_))
            | Self::Bridge(_)
            | Self::Engine(PipelineError::Write(_) | PipelineError::Review(_)) => {
                StatusCode::BAD_GATEWAY
            }
            Self::Store(_)
            | Self::Project(ProjectError::Store(_))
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
