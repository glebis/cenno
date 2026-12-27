// Builds the playable full-screen interview from the app's own components.
// Output is committed to site/public/fullscreen/, like the widget gallery.
// Rebuild with `npm run fullscreen` in site/. CENNO_SRC points at another
// checkout's src/ (with its node_modules) when the code to show isn't in this one.
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

const here = __dirname;
const app = path.resolve(process.env.CENNO_SRC ?? path.resolve(here, "../../../src"));

/**
 * The recorded board sounds may ship inside the app but may not be published
 * as files, and this bundle is public. Drop them even if they exist locally;
 * the board then uses its synthesised clatter.
 */
function withoutLicensedSounds(): Plugin {
  const glob = /import\.meta\.glob<SoundData>\([^)]*\)/;
  return {
    name: "without-licensed-sounds",
    enforce: "pre",
    transform(code, id) {
      if (!id.endsWith("/flipdot/sound.ts")) return null;
      if (!glob.test(code)) this.error("sound.ts loads its samples differently now; update this plugin before publishing");
      return code.replace(glob, "({} as Record<string, SoundData>)");
    },
    load(id) {
      if (id.includes("soundData.local")) this.error("licensed board sounds must not be published");
      return null;
    },
  };
}

export default defineConfig({
  root: here,
  base: "/fullscreen/",
  plugins: [withoutLicensedSounds(), react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  resolve: {
    alias: [
      { find: /^@app\//, replacement: `${app}/` },
      { find: "@tauri-apps/plugin-opener", replacement: path.join(here, "../stubs/opener.ts") },
      { find: /^@tauri-apps\/api\/(core|event)$/, replacement: path.join(here, "backend.ts") },
    ],
    dedupe: ["react", "react-dom"],
  },
  build: {
    outDir: path.resolve(here, "../../public/fullscreen"),
    emptyOutDir: false,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      output: { entryFileNames: "fullscreen.js", assetFileNames: "fullscreen[extname]" },
    },
  },
});
