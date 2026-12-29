import { rm } from "node:fs/promises";
import path from "node:path";
import { defineConfig } from "vite";
import type { HtmlTagDescriptor, Plugin, ResolvedConfig } from "vite";
import AutoImport from "unplugin-auto-import/vite";
import Components from "unplugin-vue-components/vite";
import vue from "@vitejs/plugin-vue";
import UnoCSS from "unocss/vite";
import { cleanBuildOutput } from "./scripts/lib/clean-build-output.mjs";
import { ocrSourcePlugin } from "./scripts/lib/ocr-source-reuse.mjs";

const TAURI_OCR_STUB_ID = "\0tauri-browser-ocr-stub";

function stubBrowserOcrInTauri(): Plugin {
  return {
    name: "stub-browser-ocr-in-tauri",
    apply: "build",
    enforce: "pre",
    resolveId(id) {
      if (process.env.TAURI_ENV_PLATFORM && id === "@paddlejs-models/ocr") {
        return TAURI_OCR_STUB_ID;
      }
    },
    load(id) {
      if (id === TAURI_OCR_STUB_ID) {
        return [
          "export async function init() { throw new Error('桌面端已内置原生 PP-OCRv5 引擎'); }",
          "export async function recognize() { throw new Error('桌面端已内置原生 PP-OCRv5 引擎'); }",
        ].join("\n");
      }
    },
  };
}

function pruneTauriLegacyOcrModels(): Plugin {
  let config: ResolvedConfig | undefined;
  return {
    name: "prune-tauri-legacy-ocr-models",
    apply: "build",
    configResolved(resolved) {
      config = resolved;
    },
    async closeBundle() {
      // Tauri desktop builds bundle external PP-OCRv5 models in src-tauri/resources;
      // prune legacy browser PaddleJS weights from dist/ so they are not embedded in the .exe.
      if (!process.env.TAURI_ENV_PLATFORM || !config?.build.write) return;
      const outDir = path.resolve(config.root, config.build.outDir);
      await rm(path.join(outDir, "ocr-models"), { recursive: true, force: true, maxRetries: 3 });
    },
  };
}

// 本地运行用。OCR 用 WebGL，导出用 File System Access API，
// 需在 Chrome / Edge 里以 http://localhost 打开（不是 file://）。
export default defineConfig({
  base: "./",
  plugins: [
    cleanBuildOutput(),
    stubBrowserOcrInTauri(),
    pruneTauriLegacyOcrModels(),
    {
      name: "preload-home-workspace",
      apply: "build",
      transformIndexHtml(_, { bundle, chunk }) {
        if (!bundle || !chunk) return;
        // Download the workspace during startup. Its store modules still execute
        // only after the desktop data migration in main.js has completed.
        const home = Object.values(bundle).find(output => output.type === "chunk" &&
          output.moduleIds.some(id => id.endsWith("/src/App.vue")));
        if (home?.type !== "chunk" || home === chunk) return;
        const seen = new Set([chunk.fileName, ...chunk.imports]);
        const scripts: HtmlTagDescriptor[] = [];
        function preload(file: string) {
          const dependency = bundle?.[file];
          if (seen.has(file) || dependency?.type !== "chunk") return;
          seen.add(file);
          scripts.push({ tag: "link", attrs: { rel: "modulepreload", crossorigin: "", href: "./" + file } });
          dependency.imports.forEach(preload);
        }
        preload(home.fileName);
        return [
          ...scripts,
          ...Array.from(home.viteMetadata?.importedCss ?? [], file => ({
            tag: "link", injectTo: "head" as const, attrs: { rel: "stylesheet", crossorigin: "", href: "./" + file },
          })),
        ];
      },
    },
    { ...ocrSourcePlugin(), enforce: "pre" },
    UnoCSS(),
    vue(),
    AutoImport({
      imports: ["vue","@vueuse/core"],
      dirs: ["src/composables"],
      dts: "src/auto-imports.d.ts",
      exclude: [/[\\/]node_modules[\\/]/, /[\\/]\.git[\\/]/, /[\\/]dist[\\/]/],
    }),
    Components({
      globs: ["src/components/**/*.vue", "!src/components/reimbursement/**"],
      dts: "src/components.d.ts",
      exclude: [/[\\/]node_modules[\\/]/, /[\\/]\.git[\\/]/, /[\\/]dist[\\/]/],
    }),
  ],
  server: {
    port: 5173,
    open: true,
    proxy: {
      // PaddleOCR 官方异步 API 不带 CORS 头，浏览器开发期经本代理同源转发；
      // 打包后的桌面端走 Rust 侧请求（lib.rs http_request），不经此代理。
      "/vl-api": {
        target: "https://paddleocr.aistudio-app.com",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/vl-api/, ""),
      },
    },
  },
  build: {
    // 显式要求构建前清空输出目录，防止旧 chunk 持续累积进 Tauri 打包产物。
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "vue-runtime", test: /[/\\]node_modules[/\\](?:vue|@vue)[/\\]/ },
            { name: "vendor-pdfjs", test: /[/\\]node_modules[/\\]pdfjs-dist[/\\]/ },
            { name: "vendor-pdf-lib", test: /[/\\]node_modules[/\\](?:pdf-lib|@pdf-lib)[/\\]/ },
            { name: "vendor-exceljs", test: /[/\\]node_modules[/\\]exceljs[/\\]/ },
            { name: "vendor-xlsx", test: /[/\\]node_modules[/\\]xlsx[/\\]/ },
            { name: "vendor-ocr", test: /[/\\]node_modules[/\\]@paddlejs/ },
          ],
        },
      },
    },
  },
  optimizeDeps: {
    // 这些库体积大或含 worker，交给 Vite 预构建
    include: ["pdfjs-dist", "pdf-lib", "xlsx", "@paddlejs-models/ocr"],
    rolldownOptions: { plugins: [ocrSourcePlugin()] },
  },
});
