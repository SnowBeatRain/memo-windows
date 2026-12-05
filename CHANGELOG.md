# Changelog

All notable changes to this project will be documented in this file.

## [0.0.2] - 2026-12-05

### Added
- **Three-Pane Apple Notes UI**: Folder/Tag sidebar, List & Gallery card views, and rich-text editor with Light/Dark theme support.
- **Rich Formatting & iOS 18–27 Features**:
  - Paragraph styles (Title, Heading, Subheading, Body, Monospaced), Blockquote, Bullet/Dash/Numbered lists, and 5 dual-tone Highlight colors.
  - Interactive circular Checklists with auto-sort checked items to bottom and batch actions.
  - Collapsible heading sections, live Math Notes (`=` expression & variable evaluation), `>>` Note/Section linking, Tables, Dividers, Image attachments, and 7 Lines & Grids paper styles.
- **Privacy & Interoperability**:
  - AES-256-GCM note locking (`PBKDF2-SHA256` wrapped vault key) keeping titles visible while encrypting bodies at rest.
  - Smart Folders, `#tag` browser, 30-day Recently Deleted trash, and Markdown (`.md`) import/export.
- **Installer & Version Management**:
  - Standalone `Setup.exe` one-click installer with customizable install directory and independent user data directory, plus standard Windows `Uninstall.exe`.
  - Unified `VERSION` management (`0.0.2`) and `scripts/bump-version.ps1`.

## [0.0.1] - 2026-12-05

### Added
- Initial lightweight WinForms plain-text memo prototype with auto-save, instant search, and local `.txt` storage.
