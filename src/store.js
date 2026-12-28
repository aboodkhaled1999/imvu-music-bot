const fs = require("fs");
const path = require("path");

class JSONStore {
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
    this.writeQueue = Promise.resolve();
    this.lock = false;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  read(key, fallback) {
    try {
      if (!fs.existsSync(this.filePath)) return fallback;
      const data = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback;
    } catch {
      return fallback;
    }
  }

  write(key, value) {
    // Serialize in-process writes so a rapid second update cannot overwrite
    // the object read by the first update.
    this.writeQueue = this.writeQueue.then(() => {
      this._write(key, value);
    }).catch(error => {
      throw error;
    });
    return this.writeQueue;
  }

  _write(key, value) {
    let data = {};
    try {
      if (fs.existsSync(this.filePath)) data = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    } catch (error) {
      this._backup();
    }
    data[key] = value;
    const temp = `${this.filePath}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    const fd = fs.openSync(temp, "r+");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, this.filePath);
  }

  _backup() {
    if (!fs.existsSync(this.filePath)) return;
    const backup = `${this.filePath}.bak`;
    try {
      fs.copyFileSync(this.filePath, backup);
    } catch {}
  }
}

module.exports = { JSONStore };
