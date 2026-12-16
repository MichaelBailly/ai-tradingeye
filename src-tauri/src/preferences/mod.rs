pub mod model;
pub mod store;

pub use model::{DesktopPreferences, LoadPreferencesResult};
pub use store::{CURRENT_PREFERENCES_VERSION, PREFERENCES_FILENAME, PreferencesStore};
