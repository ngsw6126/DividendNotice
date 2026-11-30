// Small JSON-file store. Writes go to a temp file first, then get renamed, so a crash cannot leave a half-written file.
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.data = { users: {} };
    if (fs.existsSync(file)) {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  user(userId) {
    if (!this.data.users[userId]) {
      this.data.users[userId] = { watchlist: [], subscriptions: [], history: [] };
    }
    return this.data.users[userId];
  }

  allUsers() {
    return Object.entries(this.data.users);
  }
}
