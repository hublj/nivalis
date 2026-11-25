//! Git helpers shared by RPC surfaces (badge, status) and the native Git tools.

pub mod badge;
pub mod executor;
pub mod push;
pub mod secrets;
pub mod tools;

#[cfg(test)]
mod badge_test;
#[cfg(test)]
mod tools_test;
