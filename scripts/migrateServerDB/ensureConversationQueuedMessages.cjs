const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ensureConversationQueuedMessages = async (client) => {
  const sql = readFileSync(
    join(__dirname, 'migrations/0077_conversation_queued_messages.sql'),
    'utf8',
  );
  await client.query(sql);
};

module.exports = { ensureConversationQueuedMessages };
