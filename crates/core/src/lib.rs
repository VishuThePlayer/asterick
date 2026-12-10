//! Core of the harness: model access, the agent loop, tools and storage.
//!
//! This crate has no HTTP server and reads no configuration or environment, so the same logic
//! can be hosted by the web server today and by a desktop shell later.

pub mod agent;
pub mod bridge;
pub mod context;
pub mod engine;
pub mod model;
pub mod store;
pub mod tools;
pub mod xlab;
