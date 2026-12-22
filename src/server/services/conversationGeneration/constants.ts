export const CONVERSATION_GENERATION_TASK = 'conversation_generation';
export const CONVERSATION_GENERATION_TURN_COMPLETE = 'conversationGenerationTurnComplete';

export const CONVERSATION_GENERATION_CHECKPOINT_MS = 250;
export const CONVERSATION_GENERATION_CHECKPOINT_CHARS = 32;
export const CONVERSATION_GENERATION_SSE_HEARTBEAT_MS = 15_000;
export const CONVERSATION_GENERATION_EVENT_PAGE_SIZE = 200;
/** Resume from Last-Event-ID only when the gap is this small; otherwise live-tail. */
export const CONVERSATION_GENERATION_SSE_REPLAY_GAP_MAX = 1000;
export const CONVERSATION_GENERATION_SWEEP_INTERVAL_MS = 15_000;
export const CONVERSATION_GENERATION_HEARTBEAT_MS = 10_000;
export const CONVERSATION_GENERATION_STALE_PROCESSING_MS = 90_000;
export const CONVERSATION_GENERATION_MAX_ATTEMPTS = 8;
/** Sequential model-and-tool rounds allowed in one send. */
export const CONVERSATION_GENERATION_MAX_TOOL_TURNS = 32;
/** Identical tool call (identifier, API name, canonical arguments) repeated this many rounds. */
export const CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS = 4;
export const CONVERSATION_GENERATION_MAX_SUPERVISOR_ROUNDS = 8;
/** ChatHub backoff for empty title transcripts: 1s, 2s, 4s, then cap at 8s. */
export const titleTranscriptRetryDelayMs = (attempt: number) =>
  Math.min(8000, 1000 * 2 ** Math.max(0, attempt - 1));
// Drain unmarked terminal jobs so leftover LOADING_FLAT rows can be cleared
// after a crash between the terminal status write and placeholder cleanup.
export const CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE = 100;

export const FETCH_ON_CLIENT_ERROR =
  'This model is configured to run in the browser and no server-reachable API credentials were found. Durable background generation requires a provider API key on the server.';
