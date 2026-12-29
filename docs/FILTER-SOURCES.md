# Filter-source inventory and compiler limits

## Pinned upstream source

- Repository: https://github.com/easylist/easylist
- Homepage: https://easylist.to/
- Revision: f284933807ba8e9891ad4f7fe83f92f85b92aba3
- Licence: GPL-3.0-or-later or CC BY-SA 3.0-or-later; LocalCache selects GPL-3.0-or-later.
- Attribution: **The EasyList authors (https://easylist.to/)**
- Maintainer credits: Fanboy (Ryan Brown), MonztA, Khrin, Yuki2718 and the wider contributor community.

## Included upstream text files

| Local path | Purpose |
| --- | --- |
| third_party/easylist/easylist/easylist_general_block.txt | General network ad-blocking rules |
| third_party/easylist/easylist/easylist_specific_block.txt | Site-specific network ad-blocking rules |
| third_party/easylist/easylist/easylist_general_block_popup.txt | General popup-related filter entries (only entries supported by the DNR compiler are used) |
| third_party/easylist/easylist/easylist_specific_block_popup.txt | Site-specific popup-related filter entries (only entries supported by the DNR compiler are used) |
| third_party/easylist/easylist/easylist_general_hide.txt | Generic CSS element-hiding rules |
| third_party/easylist/easylist/easylist_specific_hide.txt | Site-specific CSS element-hiding rules |
| third_party/easylist/easylist/easylist_allowlist_general_hide.txt | Generic element-hiding exceptions |
| third_party/easylist/easyprivacy/easyprivacy_general.txt | General tracking protection rules |
| third_party/easylist/easyprivacy/easyprivacy_specific.txt | Site-specific tracking protection rules |

The broader upstream ad-server domain file and unrelated external subscriptions are intentionally not included in this first store-focused build. No filter list is fetched from the internet while users browse.

## Compilation behavior

npm run compile:filters parses the checked-in source files and writes the two static DNR rule files, the cosmetic content-script catalogue, and filters/metadata.json.

The compiler report records parsed, compiled, skipped, invalid and unsupported counts. The network compiler emits only patterns and options it can safely express using the Chrome declarativeNetRequest API. Regular-expression patterns and unsupported/advanced modifiers are not silently converted to approximate rules.

The cosmetic compiler packages standard element-hiding selectors and domain exceptions. The page content script applies a bounded subset, validates selectors with the browser's CSS selector support, and skips unsupported or invalid selectors. Procedural selectors, scriptlets, CSS-style modifiers and HTML filtering are not enforced.

A successful compilation means the listed rules were translated into the target rule format; it does not prove that every filter works on every website. Browser runtime testing is still required.
