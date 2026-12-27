const fs = require("fs");
const path = require("path");

class JSONStore {
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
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
    let data = {};
    try {
      if (fs.existsSync(this.filePath)) data = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    } catch {}
    data[key] = value;
    const temp = `${this.filePath}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2));
    fs.renameSync(temp, this.filePath);
  }
}

module.exports = { JSONStore };
