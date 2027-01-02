# LocalCache Website Learning — privacy disclosure

LocalCache Website Learning stores only information that the user deliberately chooses to save: a website hostname, whether learning is enabled for that hostname, an observation category, a short user-written note and timestamps.

The extension reads the active tab hostname only after the user clicks its toolbar action. It does not read the page title, page contents, page path, full URL, browsing history, network requests, form fields, credentials, OTPs, payment information or government identifiers. No content script is injected into websites.

Records are stored in Chrome's `storage.local` area on the device. They are not synchronized, uploaded, shared with third parties or used for analytics. The storage area is not encrypted by this extension; users should not write sensitive information in notes. The UI provides JSON export, per-site deletion and delete-all controls. Disabling learning stops new records but does not erase existing records.

The extension requests `activeTab` to read the current hostname following a deliberate toolbar click, and `storage` to save user-approved records locally. It requests no persistent host access.
