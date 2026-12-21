const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ensureKnowledgePages = async (client) => {
  const sql = readFileSync(join(__dirname, 'migrations/0075_knowledge_pages.sql'), 'utf8');
  await client.query(sql);
};

module.exports = { ensureKnowledgePages };
