/**
 * How many rows each destination can carry before it stops being useful.
 *
 * Kept apart from the service that reads them: these are facts about a medium
 * — how much grid fits in a readable PDF, how much a chat reply can name
 * without burying the answer — and the renderers need them without needing a
 * model client. Leaving them next to KitDataService meant importing an HTTP
 * provider to find out how long a PDF may be.
 */

/**
 * A chat answer names rows; it does not reproduce a report. Past this the
 * digest crowds out the conversation it is supposed to be informing.
 */
export const CHAT_ROW_LIMIT = 25;

/** ~17 pages of grid. A longer PDF is not a document anyone reads. */
export const PDF_ROW_LIMIT = 500;

/** A spreadsheet is a data tool; this stays well inside the download size cap. */
export const XLSX_ROW_LIMIT = 5_000;
