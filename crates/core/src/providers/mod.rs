//! Model providers beyond the local one, and the router that chooses between them.
//!
//! The local model (GLM through llama.cpp) is free and sees everything. Gemini, Groq and `OpenRouter` are
//! free-tier cloud services: they see only public X posts, web pages and images (see [`guard`]),
//! they have rate and daily limits, and they take over when the local model is down or when a
//! route says they should.

pub mod canvas;
pub mod comma;
mod config;
mod day;
mod gemini;
mod gemini_reply;
pub mod guard;
pub mod image;
mod keys;
mod openrouter;
pub mod presets;
mod relay;
mod router;
pub mod rules;
pub mod strength;
pub mod suggest;
pub mod text_tools;

pub use config::{
    AISTUDIO_PICTURE_MODELS, AiStudioConfig, AiStudioVia, Cap, CloudConfig, HopSpec, is_haiku, Limit, NeonConfig, NeonVia,
    PrivacyConfig, Provider, ProvidersConfig, RelayConfig, RoutingConfig, RoutingError, Site,
    ToolChannel,
};
pub use day::{day_start, next_reset};
pub use gemini::{GeminiClient, GeminiModel};
pub use keys::{Key, Keys, read_key};
pub use router::{
    Blocker, blocker, CapLine, CapWindow, ChatModel, KeyUsage, LOCAL_OFF, ModelUsage, NO_JUDGE, Only, Quota, Route,
    RouteTable,
    Router, Setup, Skipped, StepError, StepState, StepStatus, ToolUse, Usage,
};
