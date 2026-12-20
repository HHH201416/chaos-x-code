/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        main: "var(--bg-main)",
        panel: "var(--bg-panel)",
        "panel-2": "var(--bg-panel-2)",
        accent: "var(--accent)",
        success: "var(--success)",
        warning: "var(--warning)",
        danger: "var(--danger)",
        ink: "var(--text-main)",
        subtle: "var(--text-sub)",
      },
      borderRadius: {
        panel: "14px",
        card: "12px",
        btn: "10px",
        input: "10px",
      },
      fontFamily: {
        sans: [
          "Inter",
          "Segoe UI Variable",
          "Segoe UI",
          "PingFang SC",
          "Microsoft YaHei UI",
          "sans-serif",
        ],
        mono: ["JetBrains Mono", "Cascadia Code", "Cascadia Mono", "Consolas", "monospace"],
      },
    },
  },
  plugins: [],
};
