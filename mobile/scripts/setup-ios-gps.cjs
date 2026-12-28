const fs = require("node:fs");
const path = require("node:path");
process.chdir(path.join(__dirname, ".."));
const read = file => fs.readFileSync(file, "utf8");
const json = file => JSON.parse(read(file).replace(/^\uFEFF/, ""));
const format = data => JSON.stringify(data, null, 2) + "\n";
const pkg = json("package.json");
const config = json("app.json");
const app = config.expo ?? config;
const entry = "hdriven-entry.js";
const source = 'import "./services/vehicleBackground";\nimport "expo-router/entry";\n';
console.log("Current entry:", pkg.main, "| Static slug:", !!app.slug,
  "| Root layout TSX:", fs.existsSync("app/_layout.tsx"));
if (!["expo-router/entry", "expo-router/entry.js", entry, "./" + entry].includes(pkg.main)) {
  throw Error("Custom entry detected. Preserve it and check its imports before continuing.");
}
if (!fs.existsSync("services/vehicleBackground.ts") || !pkg.dependencies?.["expo-task-manager"]) {
  throw Error("Missing vehicle background service or expo-task-manager dependency.");
}
if (fs.existsSync(entry) && read(entry).replace(/\r\n/g, "\n") !== source) {
  throw Error("Existing hdriven-entry.js differs. No files overwritten.");
}
app.plugins ??= [];
if (!Array.isArray(app.plugins)) throw Error("Expected an Expo plugins array.");
const indices = app.plugins.map((p,i) => (Array.isArray(p) ? p[0] : p) === "expo-location" ? i : -1).filter(i=>i>=0);
if (indices.length > 1) throw Error("Multiple expo-location plugin entries found.");
const i = indices[0] ?? app.plugins.length;
const old = app.plugins[i];
app.plugins[i] = ["expo-location", {
  ...(Array.isArray(old) ? old[1] : {}),
  isIosBackgroundLocationEnabled: true,
  locationAlwaysAndWhenInUsePermission: "During an accepted or metered trip, HDRIVEN shares vehicle location with your rider and measures trip distance while the screen is locked or you use another app."
}];
pkg.main = entry;
const changes = [[entry,source],["app.json",format(config)],["package.json",format(pkg)]];
const original = changes.map(([file])=>fs.existsSync(file) ? read(file) : null);
const written = [];
try {
  changes.forEach(([file,value],index)=>{
    if (original[index] === value) return;
    written.push(index);
    fs.writeFileSync(file,value);
  });
} catch (error) {
  for (const index of written.reverse()) {
    const file = changes[index][0];
    if (original[index] === null) fs.rmSync(file,{force:true});
    else fs.writeFileSync(file,original[index]);
  }
  throw error;
}
console.log("GPS task loads before Expo Router. Files updated:",written.length);
