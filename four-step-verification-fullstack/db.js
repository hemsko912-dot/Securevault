// Simple JSON-file storage. Replace with MongoDB/MySQL later if needed.
const fs = require('fs'), path = require('path');
const FILE = path.join(__dirname, 'data', 'users.json');
fs.mkdirSync(path.dirname(FILE), { recursive: true });
let users = new Map();
try { users = new Map(Object.entries(JSON.parse(fs.readFileSync(FILE, 'utf8')))); } catch {}
const save = () => fs.writeFileSync(FILE, JSON.stringify(Object.fromEntries(users), null, 2));
module.exports = {
  get: name => users.get(name),
  create: (name, rec) => { users.set(name, rec); save(); },
  update: (name, patch) => { Object.assign(users.get(name), patch); save(); }
};
