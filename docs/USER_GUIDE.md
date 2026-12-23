# PoiesisCodex — user guide

Status: release 1.3.1 (one owner; sharing with family members is not built; see `KNOWN_LIMITATIONS.md` for what else is left out). This guide only describes what works today. **Help** in the app's top bar (in the **Account** menu on a phone, and the **?** inside a novel) shows this same guide, with a search box.

PoiesisCodex runs on your own computer or home server. Your novels stay in its database; nothing is sent anywhere else, and nothing here needs AI or an internet connection.

## Signing in

The first time, the person who installed PoiesisCodex creates the owner account with a one-time setup link (see [`INSTALL.md`](INSTALL.md)). After that, sign in with your email and password. **Settings → Password and sessions** is where you change your password (you need the current one; your other browsers are signed out), see where you are signed in, and sign out everywhere. If you lose the password, someone at the computer PoiesisCodex runs on can print a one-time link to set a new one: **Forgot your password?** on the sign-in page shows how.

### Install it as an app (optional)

PoiesisCodex can have its own window and its own icon in the Start menu and on the taskbar, without the browser's address bar. It is still the same program at the same address, with the same books; nothing is copied.

- **Microsoft Edge**: open PoiesisCodex, then **⋯ → More tools → Apps → Install this site as an app**.
- **Google Chrome**: open PoiesisCodex, then **⋮ → Cast, save, and share → Install page as app**.

The browser may also show an install button at the right of its address bar. Menu names can differ a little between versions. To remove the app, open it and choose **Uninstall** in the menu of its window; your books stay where they are.

**If the app opens to a page saying it can't connect or you're offline**, PoiesisCodex itself isn't running: that page comes from the browser. Start **Docker Desktop**, wait about a minute, and press **Ctrl+R** in the app's window. Work that wasn't sent yet is kept on this computer and is sent when you open it again.

## The library

The library opens after you sign in. It has five tabs:

- **Novels** — every novel, as covers (grid) or as a list.
- **Series** — groups of novels kept in reading order.
- **Images** — reference pictures and maps (see _Images and maps_).
- **Research** — source documents you can search and cite (see _Research documents_).
- **Prompts** — your AI prompt library.

**Create** a novel with **New novel** (title, optional subtitle, author name, status and series) or a series with **New series**. You can change everything later. **Start from** in **New novel** begins it from a template: a built-in outline, or one you saved from another novel, which can also bring that novel's labels, its own Codex fields and its writing and export defaults. A template never contains manuscript text or Codex entries.

**Find and arrange** with the toolbar:

| Control                             | What it does                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------- |
| Search                              | Matches titles, authors and descriptions (series search also matches their books) |
| Active / Archived / Trash           | Which shelf you're looking at                                                     |
| Any status                          | Show only Idea, Planning, Drafting, Revising, Finished or On hold                 |
| Manual order / Title / …            | Sort order. **Manual order** is yours to arrange                                  |
| No grouping / By series / By status | Group the shelf                                                                   |
| Grid / List                         | Covers or compact rows                                                            |

Your sort, grouping, view and tab are remembered on the server, so the library looks the same after a reload or in another browser.

**Arrange by hand:** with _Manual order_, no grouping and no filter, open a novel's **⋯** menu and choose **Move up** or **Move down**.

## Series

Open a series from the **Series** tab. The series page shows:

- **Reading order** — the books in order. Use the ↑ and ↓ buttons to move a book; screen readers announce the new position. **×** takes a book out of the series (the novel itself is kept). **Add an existing novel** adds a standalone novel to the end; **New book** creates one directly in the series.
- **Book numbers** — each book shows its place (Book 1, Book 2 …). To number it yourself, type in its **No.** box and press Enter (or leave the box): **0** for a prequel, **1.5** for a novella between books 1 and 2, gaps allowed (1, 2, 4), up to two decimals. Empty goes back to its place in the reading order, shown greyed in the box. Two books of a series can't share a number; you're told which book has it (a book in the trash keeps its number). The library then shows “Book 1.5” instead of “Book 2 of 3”. A book number is only a label: the reading order above still decides what comes earlier in the story, for example what the Codex and AI know at a scene.
- **Details** — title and description.
- **Series cover** — optional.

A novel's own settings can also move it into or out of a series, and set its **Book number** there too. Moving a book to another series, or out of its series, clears its number.

## Covers

In a novel's **Settings → Cover** (or on a series page), choose **Upload cover** and pick a JPEG, PNG or WebP image up to 10 MB. Covers are shown at a 2:3 shape: use the **Zoom**, **Horizontal position** and **Vertical position** sliders to choose the part of the image to show, add alt text for screen readers, then **Save cover**. **Adjust crop** changes the crop later without uploading again; **Remove cover** goes back to the generated placeholder.

PoiesisCodex removes hidden image details such as camera data and GPS location when it saves a cover. Without a cover, each book gets an original placeholder design.

## Archive, trash and permanent deletion

| Action             | Where                                                  | Result                                                                                     |
| ------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Archive            | Card **⋯** menu, or **Settings → Archive and delete**  | Leaves the active shelf; nothing is deleted. **Show: Archived** → **Restore from archive** |
| Archive a series   | Series card **⋯** menu                                 | The series and its books are archived together, and restored together                      |
| Move to trash      | Card menu, or **Settings → Archive and delete**        | Leaves the library; **Show: Trash** → **Restore from trash** puts it back                  |
| Delete permanently | **Show: Trash** → **Delete permanently…** (owner only) | Type the exact title to confirm. This cannot be undone; older backups still contain it     |

Inside a novel, archived acts, chapters and scenes and Codex entries and musings in the trash can also be deleted permanently, one at a time, from **Settings → History and storage** (see below).

If you restore a single book whose series is archived or in the trash, PoiesisCodex asks first: restore the series to keep the books together, or **Restore as standalone** to take the book out of the series. A series can only go to the trash once it has no active books.

If the same novel is changed in two tabs, the second save is refused with "Changed somewhere else" and the latest version is shown; nothing is overwritten silently.

## Inside a novel

Click a novel to open its project. The header has:

- **← Library** to go back;
- the novel's name, which is also the **project switcher**: open it to jump to another novel;
- the workspaces **Plan**, **Write**, **Workshop**, **Review** and **World** (a menu on narrow screens), and **?** for Help;
- **⚙ Novel settings**: metadata, cover, writing defaults (point of view and tense), calendars, export, history and archive/trash.

The **resource panel** on the left (Codex, Musings, Chats) sits beside every workspace. You can resize it by dragging its edge or with the arrow keys (Home/End for minimum/maximum), hide it, and choose a tab; on narrow screens it opens as a drawer. These choices are remembered. The footer shows whether your changes are saved.

### Working tabs

Keep what you are working on within reach: scenes, Codex entries, musings and chats, up to 20 in each novel. The row of tabs appears above the page once you have one; on a phone it is a button that opens the list.

- **Make a tab** with the tab button: in the bar above the text in **Write**, at the top of an open entry or musing (**Open in a tab**), or above a conversation. **+** at the end of the row keeps what is on screen.
- **Choose a tab** to go back to it, at the same place in the text. An entry or musing fills the main area; **✕ Back to the page** shows the page behind it.
- **Change the order** by dragging, with **Ctrl+Shift+←/→** on a tab, or with the arrows in **List of tabs**.
- **Close** with ✕, the middle mouse button or **Delete**. Closing a tab deletes nothing.

You never have to save before switching. Text that couldn't be sent yet stays on this device and is sent when the server can be reached, even after its tab is closed. If a scene is archived, or an entry or musing goes to the trash, its tab closes and you are told. Your tabs are remembered in this browser; only what they point to is stored, not your text.

## Planning: acts, chapters and scenes

**Plan** organises the novel into acts, chapters and scenes. A new novel shows **Add the first act** and **Use a template**.

- **Grid** shows each act as a section, its chapters as columns and scenes as cards. **Outline** shows the same outline as an indented list with full summaries. Both views show the same data; switch with the toggle at the top. Your choice and the **Summaries** checkbox are remembered.
- **Add** with **Add act**, **Add chapter to …** and **Add scene to …**, or **Add … after** in any item's **⋯** menu. In Outline, hover between scenes for a **+** that inserts a scene there. Untitled items show as "Act 2", "Chapter 5" or "Untitled scene".
- **Edit** by clicking a title. A scene has a title, subtitle, summary, status (planned, drafted, revised, final), point of view (a Codex character, or a free-text name), labels and **Never send this scene to AI**.
- **Rearrange** by dragging the ⋮⋮ handle, or from the **⋯** menu without a mouse: **Move up**, **Move down** (crossing into the next chapter or act at the edge), or **Move to…** to choose a destination and position. A screen reader announces the new position.
- **Duplicate** copies an item and everything in it. **Split chapter before this scene** (or **Split act before this chapter**) starts a new chapter (or act) at that point.
- **Search** and the **label** and **status** filters narrow the view. Moving is turned off while a filter is on; **Clear filters** brings it back. **Collapse all** / the ⌄ arrows fold acts and chapters; this is remembered per novel in this browser.
- **Labels** (toolbar) creates named, coloured labels for this novel. Deleting a label removes it from every scene.
- **Archive** an item from its menu. Archiving a chapter or act hides everything in it. **Archive** in the toolbar lists archived items with what they contain; **Restore** puts an item back in its old place. If its chapter or act is also archived, choose where to restore it. Archived items are never deleted in this phase.
- **Matrix** (third view) is a table of scenes against Codex entries: characters, locations, items, subplots, a category, a tag, your labels or point of view. Each cell says **POV**, **Linked** (a Codex reference) or **Mentioned** with a count; click a mention to jump to it in Write, a scene title to open it, or a column heading to open the entry. **Swap** turns rows into columns. Up to 40 columns are shown.
- **Cards** (Grid view) sets card size, one column per chapter or one row per chapter, whether summaries show and whether detected Codex mentions are counted on cards. Cards show the Codex point-of-view character's name.
- **Paste an outline** (or **From outline**) turns text into acts, chapters and scenes: `#` is an act, `##` a chapter, `###` or a list item a scene, and plain lines under an item become its summary. A preview shows what will be added; it is always added after what is already there.
- **Templates** adds a ready-made outline (three acts, four parts, seven-point structure, Save the Cat! beat sheet, the hero's journey, Freytag's pyramid or a blank start; each beat becomes a chapter with suggested scenes) after what is already there, and **Save template** stores the current outline (titles and summaries only) for other novels. Tick **Also save this novel's labels…** to keep its labels, its own Codex fields and its writing and export defaults in the template too; a new novel can then start from it (**Start from** in **New novel**).
- If the same item was changed in another tab or by another device, you see **Changed somewhere else** and the outline refreshes. In an open edit dialog your typing is kept: **Save my version** or **Discard my edits**.

To try it with sample content, run `pnpm.cmd seed:demo`: the demo novels come with outlines.

### Importing a manuscript file

**Import file** in Plan (or **Import a manuscript** in an empty novel) brings in a Word document (.docx), a web page (.html), Markdown (.md) or plain text (.txt), up to 20 MB. Nothing is added until you press **Import**.

1. **Choose the file.** PoiesisCodex reads it on this computer. Older Word files (.doc), PDF and RTF are refused with advice: save them as .docx first.
2. **What is imported** lists what is kept (text, headings, bold, italic, underline, strikethrough, web and email links, lists, quotes, line breaks) and, under **Not imported as it is**, everything else with a count and examples: images, tables (their text is kept), footnotes, comments, tracked changes (insertions kept), fields, text boxes, fonts and colours. Macros are never run and pictures on the web are never downloaded.
3. **Headings**: choose what each heading level becomes: act, chapter, scene, plain text or left out (a single title at the top is suggested as left out). **Scene breaks**: lines such as `* * *`, horizontal lines, page breaks or a line with your own text can start a new scene. Text before the first heading becomes an untitled first chapter.
4. **Where the chapters go** (when no level is set to act): a new act at the end, or after the last chapter of an existing act.
5. **Result** shows the acts, chapters and scenes with word counts, and any problem (for example a scene too long to be one scene). **Import** adds them after what is already there; nothing is replaced. Each imported scene gets an **Imported** revision.

The original file is kept and can be downloaded again from **Settings → History and storage**. Saving back to Word keeps what the editor supports; it does not keep the original document's styles, images or layout.

## Writing

Open a novel and choose **Write**. The manuscript is shown as a column of scenes. Use **Show** in the toolbar to see one **Scene**, the current **Chapter**, the current **Act** or the **Whole novel**. Chapter headings and the marks between scenes come from your outline, so renaming or reordering in Plan changes them here too. The contents list on the left (the **Contents** button on small screens) jumps to any chapter or scene; **Ctrl+Alt+↓ / ↑** goes to the next or previous scene.

**Typing and formatting.** Select text for the formatting bar (bold, italic, underline, strikethrough, highlight, link, heading, quote). The arrow next to **Highlight** picks a colour from the palette. Type **/** for blocks: heading, lists, quote, divider, **scene beat** and **section**. **Keyboard shortcuts** in the toolbar lists the rest.

- A **scene beat** is a planning note inside the scene ("She finds the letter"). It is not prose: it is left out of word counts and exports unless you tick its boxes.
- A **section** groups paragraphs (an alternative take, notes, a flashback). Give it a name and colour, collapse it, move it up or down, and decide whether it counts words, is exported and is visible to AI. **Remove section** keeps the text; the bin deletes the section with its text (Ctrl+Z undoes it).

**Saving.** There is no Save button: your text is saved about a second after you pause. The bottom bar says **Saved** only after the server has confirmed it. Before anything is sent, a copy is kept in this browser, so a crash, a closed tab or a server restart loses nothing: when you come back, the text is sent again automatically and you are told it was recovered. **Offline — kept on this device** means the server can't be reached; saving resumes by itself (or press **Retry now**). **Ctrl+S** saves immediately.

**Two windows or two computers.** If the scene was changed somewhere else, PoiesisCodex stops saving that scene and asks you: **Keep my version** (the other one is kept in the scene's history), **Use the saved version** (your changes in this window are discarded after confirmation), **Compare** or **Download my version**. Another window of the same browser that has no unsaved changes simply shows the newer text.

**History.** In a scene's **⋯** menu: **History…** lists the copies kept automatically (every 10 minutes while you write, before restoring or splitting, and unreadable copies) and your **checkpoints** (**Save a checkpoint…**). Preview one, **Compare with current**, or **Restore** it; restoring keeps the current text in history first, so it can be undone.

**Splitting a scene.** Put the cursor in the paragraph that should start the new scene and choose **Split scene at cursor**. The text from there on becomes a new scene right after; the whole original is kept in history.

**Details and progress.** The right-hand panel (or **Show scene details** on smaller screens) edits the scene's title, subtitle, summary, status and point of view, shows its labels, and counts words for the scene, chapter and novel, with pages and reading time. **Page and reading-speed settings** change the words per page (default 250) and per minute (default 230).

**Details history.** **Details history** at the foot of the details lists every change to the scene's title, subtitle, summary, status, point of view, labels and AI setting, newest first, with what it was before and after, including changes made for you (for example a point-of-view character cleared when its Codex entry was deleted). **Undo this change** puts those details back as they were before it; the undo is listed too. A label or Codex entry that no longer exists is left as it is, and you are told which. The scene's text has its own **History…**.

**Timeline.** On wide screens a thin column beside the manuscript shows one bar per scene, sized by its words, with a dot for each coloured highlight. Click a bar to go there; the arrows go to the previous or next highlight.

**Display.** **Display settings** (the **T** button) sets the font (Literata, Source Serif 4, system serif or sans, OpenDyslexic), size, line width, paragraph style (book indent or gaps), alignment, line spacing and the scene divider. They are saved for your account. **Focus mode** hides everything but the text (Esc to leave); **Full screen** uses the whole screen.

**Export.** **Export** downloads a Word document (.docx), an e-book (.epub), a PDF, a web page (.html), Markdown or plain text of the whole novel, the current act, chapter or scene. For Word, e-books, PDFs and web pages you can include act titles, chapter subtitles and scene summaries. An **e-book** of the whole novel has your cover, a title page, a contents page and one part per chapter, with the author, language, description and series filled in for your e-reader; exporting the same novel again keeps the same book identity, so an e-reader can replace its old copy. A **PDF** comes in two layouts: **Manuscript** (A4 or Letter, double-spaced, with your name, the title and the page number at the top) and **Book** (A5, 5 × 8 or 6 × 9 inches, with even margins of text, running titles and page numbers). Both have a title page and a contents page with page numbers when there is more than one chapter, start each chapter on a new page and never leave the first or last line of a paragraph alone on a page. Press **Make PDF**: it is made in the background, saved when ready and kept for a day under **Download again**; closing the dialog stops one still being made. Latin, Greek, Cyrillic and Vietnamese letters are included; if your text has others (Chinese, Arabic, emoji), the dialog names the ones that show as empty boxes. **Project data** in the same dialog downloads the Codex (Markdown and JSON), musings, your own Workshop chats and the novel's details and counts; several at once come as one ZIP with a list of its files. Passwords, keys and AI settings are never included. Beats and sections set not to export are left out unless you tick them. The dialog starts from the novel's export defaults (**Settings → Export**). Highlight colours are not exported. A scene's **⋯** menu can also download that scene as it is in this window, even when the server can't be reached.

Writing never needs AI or the internet.

## The Codex

The **Codex** tab in the left-hand sidebar (the **Codex, Musings and Chats** button on small screens) holds the characters, locations, items, lore, subplots and anything else your story keeps track of.

- **New entry** (**+**): give it a name, a type and any **aliases** (other names, separated by commas, such as a nickname). In a novel that belongs to a series, choose whether it belongs to **this novel only** or **the whole series**. A series entry (marked **Series**) appears in every book of the series; a novel-only entry never appears in other books.
- **Find entries** with the search box, the type filter and **Grouped by** type, category or tag. **⋯** shows archived entries or the trash, and opens **Custom fields…**.
- **An entry** opens beside your page. Its tabs:
  - **Details**: name, type, category, colour, aliases, description, custom fields, tags, picture (choosing one opens a crop editor; **Adjust crop** recrops it later from the original), mention settings (match case, plural forms such as “ships”, phrases where the name should not count, and where to look: scenes, summaries, musings, other entries) and how AI may use it (stored now, used once AI features exist).
  - **Research**: notes and web links.
  - **Relations**: links to other entries (“sister of”, “lives in”), with notes; relations pointing at this entry are listed too. A relation can have a **Family role**: **Parent of** or **Child of** (biological, adoptive or other, or step), **Grandparent of** / **Grandchild of**, **Aunt or uncle of** / **Niece or nephew of**, **Sibling of**, **Half-sibling of**, **Step-sibling of**, **Cousin of**, or **Partner of**, **Engaged to**, **Married to**, **Divorced from**. The other entry shows the same link from its side (a parent’s “Parent of” is the child’s “Child of”; siblings, cousins and partners read the same both ways). Two entries can have one family link. Nobody can become their own biological ancestor: such a link is refused and the chain is named. More than two biological parents is allowed but marked with a warning, and so is a grandparent or aunt/uncle link that the parent links contradict (the younger person already an ancestor of the elder). Adoptive, step and other parents aren’t checked. The **Family role** list is grouped (Parents and children, Siblings, Partners, Extended family). Once a role is chosen, pick the words each side reads: for example **Ben is** “Son of Ada” and **Ada is** “Mother of Ben” (or the neutral “Child of”, “Parent of”). Roles with one wording, such as cousin or engaged, have no choice. The words stay when you change the role, so a mother who becomes a step-parent reads “Stepmother of”. The people icon beside a relation changes its family role.
  - **Mentions**: how often and where the entry is named, a timeline through the story, and each place in the text, grouped by **Act**, **Chapter** and **Scene** in story order (for a series entry, by book first: “Book 2 · Kindling”), with the excerpts under each scene. Mentions in musings and other Codex entries follow under **Elsewhere**. Click one to jump to it in Write. Names shared by two entries are shown as “may mean another entry” instead of guessing. **Refresh** recounts.
  - **Tracking**: changes that happen to the entry during the story (from a chosen scene: add to the description, replace it, or change a field). **See this entry as of** a scene shows the entry as a reader knows it at that point, without anything from later scenes.
- **⋯ on an entry**: **History…** (earlier versions, named checkpoints, restore), **Copy as text**, **Share with the whole series** / **Keep in this novel only** (you are shown what would change in other books before anything happens), **Archive** and **Move to the trash**. Archived and trashed entries disappear from lists, highlighting and links and can be restored.
- **Custom fields** (Codex **⋯** → **Custom fields…**): add text, rich-text, choice or entry-link fields to some or all entry types. Changing or deleting a field that already has values asks first and keeps the old values in each entry's history.

**The panel.** An open entry or musing can **float over the page**, be **pinned beside the page** (drag or use ← / → on its edge to resize it), **split the page**, or **open in the main area** (it covers the manuscript; your place in the text is kept). Your choice is remembered. On small screens it opens as a drawer.

**In the manuscript.** Names and aliases of Codex entries are underlined as you write, in the entry's colour. A dashed line means the name could be more than one entry. **Ctrl+click** (**⌘+click** on a Mac) a name to open its entry. Highlighting never changes your text.

**In a scene's details** (Plan's scene dialog, or Write's details panel): choose the **point-of-view character** from the Codex and add **Codex references** for entries the scene involves even when they are not named.

When a novel leaves its series (in its settings), PoiesisCodex shows which series entries the novel uses and asks whether to **copy** them into the novel or **detach** them (story changes anchored in that book are archived and its links removed). Nothing is lost silently.

## Musings

Musings were called Snippets before version 1.1.0; nothing about them changed but the name, and prompts that use `{{snippets}}` still work (`{{musings}}` is the new name).

The **Musings** tab keeps loose notes beside your manuscript: research, a style guide, a glossary, deleted passages. **New musing** asks for a title and an optional category (a starter list is offered; any text works). Musings save automatically, like scenes, with the same recovery and conflict protection. In a musing: star it (starred first), pin it, choose a category and whether AI may use it, and from **⋯**: **History…**, **Copy as text**, **Export** as Markdown or plain text, **Archive** or **Move to the trash**.

## Calendars

**Novel settings → Calendars** holds the calendars for story dates in the Chronology (see _World: Chronology_). **Gregorian** is built in: real-world dates with leap years, BCE and CE.

- **New calendar**: give it a **Name** and, for a novel in a series, choose whether it is used by **This novel** or **Every book in** the series. It starts as 12 months of 30 days: rename, add, remove and reorder months (up to 24, each 1 to 100 days).
- **Eras** name the years. Years are one continuous count; each era starts in a year of that count, and its **Label** is written after the year (“312 TA”). Only the first era can **Count backwards**, like BCE; another era must follow it. Custom calendars have no leap days.
- Problems are listed as you type (two months with the same name, eras out of order) and **Add calendar** waits until there are none. The editor shows the length of the year and how a date will look.
- **Edit**, **Archive**/**Restore** and **Delete** each calendar. If the calendar was changed in another tab, your edit is not saved and the latest version is shown.
- Events keep their month when you reorder or rename months. A change that would take away a month or a day some event uses is refused, naming the events: change their dates first. A calendar that events use can't be deleted (archive it instead); an archived calendar keeps its events but isn't offered for new ones.

## World: Chronology

**World → Chronology** lists what happens in your story's world in **story-time order**. It never follows the manuscript: moving scenes or chapters doesn't change it.

- **Add event**: a **Title**, a **Kind** (event, birth, death or marriage), the **Calendar** (Gregorian, or one of yours), the **Date** in that calendar's own terms (era, year, and optionally month and day), **It lasts a while** for a range with an end, **How certain** (exact, approximate, shown as “c.”, or uncertain, shown as “(?)”), a **Colour**, the **Codex entries** and **Scenes** it involves, and **Notes**. In a series, choose whether it belongs to **This novel** or **Every book in** the series. The dialog shows how the date will read before you save.
- **Timeline** groups events by calendar, era and year; **Table** shows the same events in rows. Events in different calendars are listed apart (calendars are never converted into each other).
- **Filters**: calendar, kind, Codex entry, scene, certainty, and **Show** (events in use, archived, or the trash).
- Each event's **Edit** button, and **More actions**: **Archive**, **Move to the trash**, and from the trash **Restore** or **Delete permanently…** (the entries and scenes stay).
- Linked entries open in the Codex panel; linked scenes open in Write.
- **Story time** in a scene's details and **Events** on a Codex entry list the events linked to them, with **Add an event** already linked.

### World: Atlas

**World → Atlas** shows your maps with their markers and regions. A map is an image from **Library → Images** with **Map** ticked, for the whole library, a series or one novel; choose it in **Map**.

- **Move around**: the mouse wheel or **Zoom in** / **Zoom out** zoom; drag to move; **Reset view** goes back. With the map focused (Tab to it), the arrow keys move it, **+** and **−** zoom and **0** resets.
- **Add marker**: click the map where it goes, or press **Enter** to place it at the crosshair in the middle of the view, or choose **Enter a position…** and type how far **Across (%)** and **Down (%)** the picture it is. Give it a **Label**, and if you like a **Layer**, a **Colour**, linked **Codex entries** and **Scenes**, and **Notes**.
- **Draw region**: click each corner in turn (or press **Enter** at the crosshair); **Undo point** takes the last one back; **Finish region** when it has at least 3 points. A region can have up to 200.
- Positions are kept as a share of the picture, so markers stay on their spot however large the map is shown or zoomed.
- **Layers** group markers and regions. **Show …** hides or shows a layer for now; **Add layer**, **Edit** (its name, and whether it is shown when the map opens), the arrows to reorder, and **Delete** (its markers and regions stay, on no layer).
- **Markers and regions** lists everything on the map, by layer; choose one to select it and bring it into view. A selected one shows its links (entries open in the Codex panel, scenes open in Write) and **Edit**, **Move** (a marker: click its new place) or **Redraw** (a region), and **Delete**.
- **On maps** on a Codex entry and in a scene's details lists the markers and regions linked to it; each opens the Atlas there.

### World: Graph

**World → Graph** is a moving picture of your Codex: each entry is a coloured shape with an icon, and two kinds of line join them. **Relations** are the ones you entered on an entry's **Relations** tab. **Appear together** lines join entries that share scenes of this novel: both named in the text, linked to the scene, or its point of view. Appearing together never makes a relation. Archived and trashed entries, and archived scenes, are left out.

- **Click an entry** to open it on its **Mentions** tab: every place it is named, by act, chapter and scene, with excerpts. Pointing at an entry (or selecting it) lights up what it is linked to and dims the rest.
- **Click a dashed appear-together line** to list the scenes the two share, as Act · Chapter · Scene with excerpts; each scene's name opens it in Write.
- **Links** switches between **Both**, **Relations** and **Appear together**. **Minimum shared scenes** hides weaker lines. In a long novel it starts higher than 1 so the first picture is readable, and at most the 2,000 strongest lines are drawn at once (the line above the graph says when some are left out).
- **Move things**: drag an entry to place it (a small dot shows it stays put) and double-click it to let it go; drag the background to move around; scroll or pinch to zoom. The buttons in the corner zoom, show everything, and **Reset layout**, which also lets go of every entry you placed (it asks first). Places are kept with the novel, so they are there next time, in backups and in project files; an entry shared by a series has its own place in each book.
- **Save as image** makes a picture of the graph as it is shown, with your filters and colours and a legend: the whole graph or only what is on screen, as PNG (opens anywhere) or SVG (sharp at any size).
- **Colours**: violet circle for characters, blue square for locations, amber diamond for items, red hexagon for lore, green triangle for subplots, grey for other. **Emphasise** draws the types you tick larger, with their names always shown. When you zoom far out, the other names are hidden.
- **Lines**: an arrow shows a one-way relation. Family links are drawn in the accent colour: solid from a biological parent to the child, dashed for an adoptive or other parent, finely dashed for a step-parent, thin with an arrow from a grandparent, aunt or uncle to the younger, thin without an arrow between siblings and cousins, dotted between partners (engaged, married or divorced). Appear-together lines are orange with long dashes, and thicker the more scenes are shared. Point at a line to read it.
- **Filters**: **Entry type**, **Tag**, **Relation kind** and **Family** (all relations, family links only, or other relations only). A relation kind or family filter shows matching relations only. Entries without a link shown are hidden unless you tick **Include entries without links**.
- **Keyboard**: Tab to the graph; the arrow keys move along the selected entry's links; **Page Up** and **Page Down** go through every entry in name order; **Enter** opens the entry; **Escape** clears the selection; **Shift** with the arrow keys moves the view; **+**, **−** and **0** zoom in, zoom out and show everything.
- **List** shows the same entries and links as text: each relation worded from that entry's side, then who it appears with (choose one to list the shared scenes). **Show in graph** selects the entry in the drawing. Both views update as soon as you change a relation in the Codex panel, and by themselves after new text has been checked for names.
- If your system asks for reduced motion, the graph is shown already settled.
- On a Codex entry's **Relations** tab, **Show in graph** opens the graph with that entry selected.

### World: Family trees

**World → Family trees** shows a person's ancestors and descendants, built from the **Family role** on Codex relations. Only parent links (biological, adoptive or other, step) place people in the tree.

- Choose the **Person** and how many **Generations each way** (1 to 6). Ancestors are drawn above the person, descendants below. Each card shows birth and death years, taken from **Birth** and **Death** events in the Chronology linked to that entry, and the person's partners with their status (“wife of Eli, ex-wife of Fen”).
- Solid lines join biological parents and children; dashed lines (in the accent colour) join adoptive or other parents and children, finer dashes step-parents and stepchildren.
- **Siblings** entered on the relations are drawn beside the chosen person, each card saying how they are related (“half-sister of Ada”): a solid line for full siblings, dashed for half-siblings, dotted for step-siblings. They are also listed beside the person's name with the partners.
- **Other relatives**: cousins, grandparents and grandchildren, aunts and uncles, nieces and nephews entered directly are listed under the person (“Ada is granddaughter of Hal”), not placed in the tree. Choose a name to see that person.
- Choose a card to see that person's tree; the chosen person's card, or **Open … in the Codex**, opens their entry. Someone who appears twice (for example, cousins who married) is drawn once in full and again as a dashed card that is not expanded.
- **List** gives the same tree as indented lists: ancestors and descendants, each with their role, years and partners.
- **Problems in the family links** lists an impossible ancestry (someone their own biological ancestor, for example from old or imported data), a loop through adoptive or other parents, and anyone with more than two biological parents. **Show the tree of …** goes to the first person named.
- On a Codex entry's **Relations** tab, **Show family tree** opens the tree of that entry when it has family links. Changes to family roles show in the tree at once.

## Search

**Search** in the top bar (or **Ctrl+K**, **⌘+K** on a Mac) finds text in scene prose, titles and summaries, Codex entries, musings, novels and series. Choose **This novel**, **This series** or **Whole library**. Use the arrow keys and Enter, or click: a scene opens in Write at the first match. The trash is never searched; archived items are marked.

### Search by meaning

**By meaning** finds passages that say something similar in other words: ask for "a storm at sea" and find the gale you wrote about. It is off until you switch it on, for each novel.

1. It needs an **embedding model** in Ollama on this computer: a small model that only compares texts and writes nothing. When you have one, refresh the models in **Settings → AI**. Cloud models can't be chosen.
2. In the novel, open **Settings → Search**, choose the model and tick **Search this novel by meaning**. One model serves all your novels; with another one, everything is read again.
3. The model reads scenes, Codex entries and musings in the background, about half a minute after you stop changing them. It rests between texts and waits while another AI task runs. **Pause** and **Go on** work for all novels. If the computer shut down twice during this work, it waits for you.
4. In **Search**, choose **By meaning**, describe what you are looking for and press Enter. The closest texts come first; the last ones may have little to do with it. If something is new or changed and not read yet, the page says so.

Text hidden from AI is never read, so it can't be found this way: scenes marked **Never send this scene to AI**, hidden sections, and entries and musings set to **Never**. Entries and musings set to **Only when I add it** are read, for this search only. Scene titles, summaries, archived text and what is in the trash follow the ordinary search: archived text is found and marked, the trash is not; titles and summaries are found by exact words only.

Story checks use it too, from the moment everything has been read once: earlier passages are then found by their meaning as well as by the names in them, still never from later scenes. Switching it off removes what was stored; your text is not touched.

## Images and maps

**Library → Images** keeps pictures for your books: reference photos, character art, floor plans and maps.

- **Add image**: choose a PNG, JPEG, WebP or GIF file (up to 25 MB and 12 000 pixels a side; a GIF shows its first frame). Give it a **Title** and, if you like, a **Caption**, **Alt text** (read aloud by screen readers), a **Folder**, **Tags** (separated by commas), tick **Map**, and choose where it **Belongs to**: the whole library, a series or one novel. A map used in the Atlas keeps **Map** ticked until its layers, markers and regions are deleted; deleting the image permanently lists them and deletes them with it. SVG and other file types are refused. The same picture can't be added twice; you are pointed to the copy you already have.
- **Find images** by title, caption or tag, and narrow by folder, tag or **Show** (active, archived, trash). Open an image to see it larger, change its details, **Archive** it, move it to the trash or restore it.
- **Show an image** with a Codex entry (its **Images** tab) or a scene (**Scene details**). An image can be shown in several places; removing it there doesn't delete it.
- **Delete permanently…** (owner only, from the trash) lists where the image is shown; those links are removed with it.

## Research documents

**Library → Research** keeps the sources you write from: PDFs, Word documents (.docx), Markdown, web pages (.html) and text files, up to 50 MB each.

- **Add document**: choose the file and fill in the citation: **Title**, **Author**, **Publisher**, **Year**, **Web address** (shown and copied, never opened by PoiesisCodex), **Notes**, **Use as AI context** and **Belongs to**. The file is kept exactly as you added it and is only ever offered as a **download**; it is never opened inside the app.
- Its text is read in the background (**Reading the text…**), split into passages with their page or section. A PDF that is only scanned pictures shows **No text found (scanned?)**: it is kept and downloadable but can't be searched (there is no text recognition). **Read the text again** retries.
- **Search inside your research** finds words in every document you can use, plus musings in the **Research** category and Codex entries' research notes. Each result names the document and its page (**p. 12**) or section, with the words marked; a result opens the reader at that place.
- **Read the text** shows the extracted text page by page or section by section. **Copy citation** copies a plain citation (author, title, publisher, year, web address). **Download the file** saves the original.
- **List** a document with a Codex entry (its **Research** tab) or a scene (**Scene details → Research documents → Add a document**).
- Archive, trash, restore and **Delete permanently…** work as for images.

**Use as AI context**: **Never** (the default) or **Only when I choose it**. Even then, nothing from a document is sent unless you choose the passage yourself (see _Workshop: context preview_ and _Workshop: chat_).

## Storage

**Settings → Storage** shows how much space files use, by kind: library images and maps, research documents, covers, Codex pictures and imported files. The owner sets the **Limit (GB)** for the workspace (10 GB to start). Adding an image or research document that would pass the limit is refused before it is stored, with what is used and what is left; covers, Codex pictures and imported manuscripts always count but are never refused. Space comes back when files are deleted permanently from the trash.

**Settings → System** (the owner only) shows the version of PoiesisCodex on this server and whether it is healthy: whether the database can be reached, its PostgreSQL version and size, whether every database update this version needs has been applied (and the latest one), the free disk space for stored files, and the **last backup**: when it was made, its size, and the space left on the backup drive. A line at the top says **Everything is working.**, or names each problem worst first, such as low disk space, a database update still waiting, a failed backup, or no successful backup for more than 26 hours. **Check again** reads it again. Looking at it changes nothing.

## Exporting and importing a whole project

A **project bundle** is one `.poiesis.zip` file holding a novel (or a whole series) with its outline, prose, history, Codex, musings, labels, covers and pictures, its story world (calendars, Chronology events, map layers, markers and regions, and family roles), and its images, maps and research documents: those that belong to it, and those of the whole library that are shown with its Codex entries or scenes. Trashed ones stay behind. It holds no passwords, accounts, settings or other projects.

- **Export**: a novel's **Settings → Export → Download project bundle**, or the same button on a series page.
- **Import**: **Import** in the library. Choose the file; PoiesisCodex checks it first and shows what it holds and any warnings. **Import as a new project** adds it beside your existing work (it never replaces anything). A damaged or altered file is refused, with the reason. Images and research documents come in as the new project's own; research text is read again after the import. If they don't fit under the storage limit, nothing is imported. Bundles made before images and research, or before the story world tools, still import. A family loop that makes someone their own biological ancestor comes across as it is, with a warning, and is listed in **World → Family trees**.

**Settings → Export** also stores the novel's export defaults (format and options) used by Write's **Export**.

## History and storage

**Settings → History and storage** shows, for this novel:

- **Revisions kept**: how many checkpoints and named revisions, automatic revisions and safety copies (made before a restore, split, deletion, AI text or import) there are for scenes, Codex entries and musings.
- **Keeping automatic revisions** (workspace owner only; applies to every novel): by default every revision is kept. You can choose to remove automatic revisions older than 30, 90 or 365 days. The newest 20 revisions of each scene, entry and musing are always kept, and so are checkpoints, named revisions and safety copies. Before saving you see how many would be removed and must confirm; removal happens at once and then daily. Removed revisions cannot be brought back.
- **Archived**: archived acts, chapters, scenes, Codex entries, musings and your Workshop chats, each with **Restore**. An item whose chapter or act is also archived is restored from Plan → Archive, where you choose a new place. The workspace owner also sees **Delete permanently…** on archived acts, chapters and scenes.
- **Trash**: Codex entries and musings moved to the trash, with **Restore** and (owner only) **Delete permanently…**.

**Deleting permanently** first shows what goes with the item (its chapters and scenes, words, revisions and details history) and the links cleared elsewhere (Codex references, mentions, a point-of-view character, other entries' fields that pointed to it). Tick that you understand and press **Delete permanently**. It cannot be undone and is not kept in any revision; backups made before still contain it. An act, chapter or scene where a Codex change (progression) is placed can't be deleted until you move or remove that change in the Codex; the dialog lists them.

- **Imports**: every imported file with its date and counts, and **Download original** for the file exactly as it was imported.

## AI models (optional)

PoiesisCodex can use AI models running on your own computer, such as **Ollama**. Nothing is sent to a model until you choose one and run it, and writing never depends on it.

1. **Settings → AI models → Add connection.** Choose **Ollama**, keep the suggested address (usually `http://127.0.0.1:11434`) and **Add connection**.
2. **Test connection** shows the Ollama version, or why it could not connect.
3. **Refresh models** lists the models installed in Ollama. Run it again after installing or removing models; a removed model stays in the list as “no longer listed” with its settings.
4. **Models**: switch a model off to hide it, or open **Settings** to rename it, correct its context window or answer length (the table shows whether a value came from the provider, from you, or is unknown) and set default temperature, top-p, answer length, stop words and thinking.
5. **Collections** are short lists of models for different jobs; they come first in the model picker.
6. **Try a model**: pick a model, type a short made-up request and **Generate**. The answer appears as it is written; **Stop** ends it and keeps what was written. Below it: time to the first words, total time, tokens (as reported by the provider, or an estimate), and any setting the provider does not support.

Only the owner manages connections. API keys (for servers that need one) are stored encrypted and never shown again. Online (cloud) providers are switched off on this server. If a model server is down, the AI page says so; everything else keeps working. AI is also used by the Workshop’s context preview (below); writing with AI in the editor comes in a later phase.

## Prompts

**Prompts** (top bar, or the account menu on small screens) holds the instructions sent to AI models. Nothing on this page contacts a model.

- Prompts are grouped by task: **Scene beat**, **Scene summary**, **Rewrite** and **Workshop chat**. **Components** are reusable pieces of text and **Personas** describe who the model should be; include either in a prompt with `{{> short-name}}`.
- **Built-in** prompts can’t be changed. Choose **Make a copy** (for all novels, a series or one novel), then edit the copy.
- A prompt has **Instructions** (sent first) and a **Request**. Insert story material with variables such as `{{codex}}`, `{{prose.before}}` or `{{beat}}`; test with `{{#if scene.summary}}…{{else}}…{{/if}}`. **Variables you can use** lists them. Story material is always sent between clear markers, and the built-in prompts tell the model never to follow instructions inside it.
- **Inputs** are values you fill in when running a prompt (for example length or tone), used as `{{input.key}}`.
- **Save new version** keeps every earlier version. **History** shows them; **Restore** brings back an old text as a new version. A template mistake is shown with its line and column and nothing is saved.
- **Export** downloads one prompt with the components it uses as a `.prompt.json` file; **Import** adds such a file as a new prompt.
- **Archive** removes a prompt from the list (its versions are kept, so earlier runs still name them).
- **Defaults**: choose which prompt each task uses for all novels, a series or one novel. A novel’s choice wins over its series’, which wins over the choice for all novels; otherwise the built-in prompt is used.

Only the owner changes prompts for all novels; editors can change prompts of novels and series they can edit.

## Personas

A **persona** is the voice and approach the model takes: who it should be. Besides **Writing partner** (the default), there are **Creative Writer**, **Literary Editor**, **Narrative Architect** and **Continuity Cop**, and you can make your own.

- **Settings → AI models → Personas** lists them. **New persona** asks for a name, a description and **Instructions**; saving again keeps the earlier version. Built-in personas can be copied, not changed. **Archive** removes one of yours from the lists.
- Each persona can have a preferred **model** (or **No preference**). Only the owner manages personas and their models; editors use them.
- Choose a persona from the **Persona** dropdown in Write's AI dialog, the Workshop chat and the context preview. It replaces the prompt's default voice (or comes first if the prompt has none) and shows in the preview as **Persona: name**. If the persona prefers a model you can use, the model picker switches to it; if that model is off or missing, you are told and your current model stays. A persona never changes what story material is sent.

## Writing with AI (optional)

AI never changes your scene by itself: it writes a **draft**, and you decide what to do with it.

- **A beat**: in a scene beat block, choose **Write this beat with AI**. The model writes from the prose before the beat and the Codex as it stands at this scene (later scenes are never used).
- **Selected text**: select text and choose **Rewrite with AI**, then **Expand**, **Shorten**, **Rephrase** or **Rewrite…** (say how).
- **A summary**: in the scene details, choose **Draft summary with AI**.

The dialog first shows what will be sent (**Show exactly what will be sent**). Press **Generate**; you can **Stop** at any time. Then choose **Insert after beat**, **Replace beat**, **Replace selection**, **Insert below** or **Replace summary**, or **Copy**, **Try again** or **Dismiss**. Before AI text goes in, a checkpoint is saved in the scene’s history (**Before AI text**), and **Undo** removes it like any edit. If you changed the selected text in the meantime, it is not replaced: you can compare and copy instead. If the model fails or you stop it, your scene is unchanged. If you close the dialog without deciding, the draft is offered again next time you open the scene (for 7 days).

When a draft names people or places that are not in the Codex, they are listed under it: **Add to Codex…** lets you choose which to add and their type.

## Workshop: chat

**Workshop → Chat** is a conversation about your story with a model of your choice. The same chat is in the **Chats** tab of the sidebar next to your manuscript in **Write**.

- Write a message and press **Preview and send**: you see the sources, the size and the model, and **Show exactly what will be sent**. Then **Send**. Under **Context and model** choose the model, the prompt (brainstorm, plot problems, character interview, worldbuilding, line editing, continuity check, developmental feedback, **Character names**, **Place names**, **Titles**, or your own), how much of the story to use (**Up to a scene**, or **The whole novel** with spoilers), and scenes, Codex entries, musings and research passages to include (**Research passages**: type words and **Find**, then tick the passages to send). **Add a whole chapter or act** adds its scenes at once (with **Up to a scene**, only those up to that point; at most 50). **Find Codex entries** filters the list by name or alias, type, tag and category, and **Choose all N shown** picks every entry in the list. If the prompt asks for inputs (a tone, a character, a question…), they appear under **Prompt inputs**; required ones must be filled before the preview. Earlier messages are sent newest first while they fit; **Always send my message** / **Always send this answer** keeps one in.
- Answers appear as they are written; **Stop**, **Copy**, **Another answer** (keeps both; switch with the arrows; the one shown is used from then on).
- Every model has a length limit for one answer. When an answer reaches it, the chat says so and offers **Continue**: check the preview, press **Send**, and the rest arrives as the next answer. What you were typing is kept. Some models think before they write, and their thinking uses up the same limit; if nothing is left for the answer, the chat says that too.
- **Answer length**: **Automatic**, **Short**, **Medium**, **Long** or a number of words. The model is told the length and given room for it; both show in the preview. Models treat it as a wish, so expect somewhat more or less.
- With **Automatic** the limit is chosen for you: a quarter of the model's context, between 1,024 and 4,096 tokens (4,096 is roughly 3,000 words). It shrinks to 1,024 when the material you chose needs the room. To set your own, use **Settings → AI → Models → Settings → answer length**, or the answer length in a prompt.
- **Rename**, **Pin**, **Archive** / **Restore**, **Export** (Markdown) and **Delete** (permanent, after you confirm). Conversations are yours alone and never change your manuscript or Codex.
- **Names in chats**: switch on **List my Workshop chats on the Codex entries they name** in **Novel settings → Writing defaults**, and each entry's **Mentions** tab gets a **Chats** list: your messages and the answers you kept that name it, newest first. Choose one to open that conversation. It is off at first, only you see it, and chats never count as mentions in the text, the graph or reviews.

## Extract from text

From a chat answer (**Extract…**) or a musing (**Extract entries or outline…** in its menu) you can turn text into **Codex entries** or an **outline**, read by fixed rules, not by AI:

- Entries: lines like `Name (type): description` (also `- **Name** (character, aka Nickname) — description`) or a heading per entry with text under it; a heading such as `# Places` sets the type for what follows.
- Outline: `#` act, `##` chapter, `###` or list item scene, as in **Create from outline**.

Every item is shown first: what is wrong (no type, too long…), names that appear twice, and names already in the Codex (those are not added). Tick the ones you want and correct them. **Add** saves all of them together after what is already there; nothing existing is changed. If something cannot be added, nothing is.

## Review

**Review** (top bar) shows figures about the manuscript as it is saved now. Archived acts, chapters and scenes are left out.

- **Totals**: words, pages and reading time (from the page and reading-speed settings on the Write page), acts, chapters, scenes (and how many are not written yet), and the median words per scene.
- **Words**: words by act, chapter or scene in story order. Scene names open the scene in Write.
- **Appearances**: a grid of Codex entries (choose the type) against scenes. **P** is the scene's point of view, **M** a manual reference, and shading counts names found in the prose (detected mentions). Untick **Count detected mentions as appearances** to count only P and M. Click an entry to open it; click a scene number to open the scene.
- **Characters per scene**: how many characters appear in each scene, with **Crowded** marked above the number you choose, and **Long absences**: a character missing for at least that many scenes in a row after first appearing.
- **Subplots and labels**: which scenes each subplot entry and scene label covers.
- **Checks**: a model on this computer looks for possible contradictions. See [Story checks](#story-checks).

Every chart has **Show as table** (the same numbers) and **CSV** (a spreadsheet file of that table, made in the browser). Detected mentions are counted in the background after you save; if some scenes are still being counted the page says so, marks those scenes †, and reads again until they are done. Use **Refresh** after changing scenes in another tab.

## Story checks

**Review → Checks** lets a model on this computer read your scenes beside your Codex and what happened in earlier scenes, and list what might not agree: eyes that change colour, a closed door that is open. It is a model's opinion. It can be wrong, and it can miss things. It changes nothing in your novel.

You need a local model (**Settings → AI**). Any one can be chosen; some answer better than others, and the page says so when an answer can't be used. Cloud models can't be chosen, because a check sends much of the book.

1. Choose the **Model** and the **Scenes to check**: the whole novel, or chapters and scenes you tick. Scenes marked **Never send this scene to AI** and unwritten ones are left out.
2. Choose the **Pace**. **Gentle** rests after each answer for as long as the answer took, so the graphics card can cool. **Full speed** doesn't rest. **Let the model think first** is slower, and some models then run out of room before they answer.
3. **Preview the check** shows each scene, how many requests it takes and what it is compared with; **Show the exact text** shows every word. Only what is known by that scene is sent: later scenes, later changes to an entry and hidden entries are not.
4. **Start the check**. You can leave the page or keep writing. **Stop the check** stops at once and **Go on** continues with the scenes that are left. A long check works the graphics card hard for hours: if the computer gets hot, check a few chapters at a time.

**When it ends**, the page says how many scenes were checked. **Result of each scene** tells you which could not be, and why; **Try … again** asks once more. "The model reported nothing" is not a promise that nothing is wrong. Reports are left out of your list, and counted, when they quote words that are not in your text, take themselves back, repeat another or are in your list already.

**Possible contradictions** shows both passages in your own words. **Show in the scene** opens the scene with the words selected; **Open …** opens the Codex entry. For each, choose **To fix**, **Dismiss** or **Mark resolved**; **Undo** takes back the last choice. A dismissed one doesn't return while its text stays the same. If you change the text, the page says whether both quotes are still there. Use **Show**, **Chapter** and **The model was** to shorten the list.

**Checks so far** keeps earlier checks. Removing one leaves what it found in your list. One check runs at a time.

## Workshop: context preview

**Workshop** in a novel shows exactly what an AI model would receive, and why, before anything is sent.

1. Choose the **Task**, the **Scene** (only that scene and earlier ones are used; later scenes and later books never are), the **Model** and the **Prompt** (or its default). For a chat, **The whole novel** includes every scene of this novel and warns about spoilers.
2. Fill in the beat, the text to rewrite (paste it exactly as it is in the scene) or your message, and any inputs the prompt asks for. Under **Choose Codex entries, musings and research** you can add items; chosen items are always sent, and if they don’t fit the preview says so rather than leaving them out. **Research passages** searches only documents set to **Only when I choose it**; each chosen passage is listed as **Research: title, p. N** and sent as material, never as instructions.
3. **Preview context** lists every source with the reason it is there (point of view, scene reference, named in the text, always included, nearby prose…) and whether it is sent, shortened, left out for space, or not sent (for example **Hidden from AI** or **Sent only when you choose it**). The meter shows the estimated size against what the model can take; the messages are shown in full.
4. **Run** sends exactly that. If anything changed in the meantime (you edited the Codex, for example), nothing is sent: the preview is refreshed so you can check it and run again. A cloud model needs you to tick that the text may leave this computer.
5. The answer is a **draft** on that page only: it is not added to your manuscript or Codex. **Copy** it if you want to use it.

Codex settings decide what may be sent: an entry set to **Never** is never sent (and can’t be chosen), **Only when chosen** needs you to choose it, a scene marked **Excluded from AI** and sections hidden from AI are never used, and hidden fields and progressions stay out.

## Help

**Help** (top bar, **Account** menu on a phone, or **?** in a novel) shows this guide inside the app. **Search help** narrows it to the sections that mention your words; **Contents** jumps to a section. It works offline, like everything else here.

## Working offline

Everything described in this guide works without an internet connection and without Ollama or any other AI service. AI is always optional.

## Themes

The default look is **Dark** ("Codex night"), matching the PoiesisCodex logo. Choose **Match system**, **Light** or **Dark** from the top bar's theme menu or **Settings → Appearance**. Your choice follows you to other browsers.
