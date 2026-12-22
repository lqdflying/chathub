import { createContext } from 'react';

// Mobile keeps the transcript and composer mounted behind the assistant list.
// Menus can render into document.body, outside the hidden workspace.
export const ChatWorkspaceVisible = createContext(true);
