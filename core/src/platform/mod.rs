//! Operating-system boundaries shared by backend features.
pub mod app_config;
pub mod dirs;
pub(crate) mod dns;
pub(crate) mod ipc;
pub mod omarchy_font;
pub(crate) mod private_fs;
#[cfg(test)]
mod tests;

#[cfg(windows)]
mod windows_security;
#[cfg(all(test, windows))]
mod windows_tests;
