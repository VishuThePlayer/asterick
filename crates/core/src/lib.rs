//! Core of Asterick: model access, the agent loop, tools and storage.
//!
//! This crate has no HTTP server and reads no configuration or environment, so the same logic
//! can be hosted by the web server today and by a desktop shell later.

pub mod ability;
pub mod agent;
pub mod artifacts;
pub mod autopilot;
pub mod bridge;
pub mod chat;
pub mod context;
pub mod engine;
pub mod github;
pub mod images;
pub mod model;
pub mod privacy;
pub mod projects;
pub mod prompt;
pub mod providers;
pub mod shiplog;
pub mod skills;
pub mod store;
pub mod processes;
pub mod tasks;
pub mod tools;
pub mod trace;
pub mod xai;
pub mod xlab;
