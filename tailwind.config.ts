import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        /* ── The Editorial Authority Palette ── */
        primary: {
          DEFAULT: "#002045",
          dark: "#001530",
          light: "#e8edf3",
          container: "#1a3a5c",
          50: "#f0f4f8",
        },
        secondary: {
          DEFAULT: "#b7102a",
          dark: "#8f0c20",
          light: "#fce8eb",
          container: "#d4364d",
        },
        tertiary: {
          DEFAULT: "#371800",
          light: "#f5ede8",
        },
        surface: {
          DEFAULT: "#faf9f6",
          "container-lowest": "#ffffff",
          "container-low": "#f3f1ec",
          container: "#ebe8e1",
          "container-high": "#e2dfd7",
          "container-highest": "#e9e6de",
          secondary: "#f3f1ec",
          tertiary: "#ebe8e1",
          dark: "#002045",
        },
        "on-surface": {
          DEFAULT: "#141618",
          variant: "#46494f",
        },
        "on-primary": "#ffffff",
        outline: {
          DEFAULT: "#6e7178",
          variant: "#d4d1c9",
        },
        "inverse-surface": "#1c1e20",
        "inverse-on-surface": "#f3f1ec",
        txt: {
          primary: "#141618",
          secondary: "#46494f",
          muted: "#5f6268",
          inverse: "#ffffff",
        },
        border: {
          DEFAULT: "#1416181f",
          light: "#14161812",
          strong: "#14161838",
        },
        rule: "#d4d1c9",
        /* Legacy aliases for gradual migration */
        goto: {
          green: "#002045",
          dark: "#001530",
          light: "#e8edf3",
          50: "#f0f4f8",
        },
      },
      fontFamily: {
        serif: ["var(--font-newsreader)", "Georgia", "Times New Roman", "serif"],
        sans: ["var(--font-work-sans)", "system-ui", "sans-serif"],
      },
      fontSize: {
        "display-lg": ["3.5rem", { lineHeight: "1.1", letterSpacing: "-0.02em", fontWeight: "800" }],
        "display-md": ["2.75rem", { lineHeight: "1.15", letterSpacing: "-0.02em", fontWeight: "800" }],
        "display-sm": ["2.25rem", { lineHeight: "1.2", letterSpacing: "-0.01em", fontWeight: "700" }],
        "headline-lg": ["2rem", { lineHeight: "1.25", letterSpacing: "-0.01em", fontWeight: "700" }],
        "headline-md": ["1.75rem", { lineHeight: "1.3", letterSpacing: "-0.005em", fontWeight: "700" }],
        "headline-sm": ["1.5rem", { lineHeight: "1.35", fontWeight: "600" }],
        "title-lg": ["1.375rem", { lineHeight: "1.4", fontWeight: "600" }],
        "title-md": ["1.125rem", { lineHeight: "1.5", fontWeight: "600" }],
        "title-sm": ["0.875rem", { lineHeight: "1.5", fontWeight: "600" }],
        "body-lg": ["1.0625rem", { lineHeight: "1.75", fontWeight: "400" }],
        "body-md": ["0.9375rem", { lineHeight: "1.7", fontWeight: "400" }],
        "body-sm": ["0.8125rem", { lineHeight: "1.6", fontWeight: "400" }],
        "label-lg": ["0.875rem", { lineHeight: "1.5", fontWeight: "500", letterSpacing: "0.01em" }],
        "label-md": ["0.75rem", { lineHeight: "1.5", fontWeight: "500", letterSpacing: "0.05em" }],
        "label-sm": ["0.6875rem", { lineHeight: "1.5", fontWeight: "500", letterSpacing: "0.05em" }],
      },
      borderRadius: {
        DEFAULT: "0.75rem",
        sm: "0.375rem",
        xs: "0.25rem",
        md: "0.375rem",
        full: "9999px",
      },
      boxShadow: {
        ambient: "0 4px 40px rgba(25, 28, 29, 0.06)",
        "ambient-lg": "0 8px 60px rgba(25, 28, 29, 0.08)",
        nav: "0 1px 20px rgba(25, 28, 29, 0.04)",
        card: "0 1px 3px rgba(25, 28, 29, 0.04)",
        "card-hover": "0 4px 20px rgba(25, 28, 29, 0.06)",
        ghost: "inset 0 0 0 1px rgba(196, 198, 208, 0.2)",
      },
      spacing: {
        18: "4.5rem",
        22: "5.5rem",
      },
      animation: {
        "fade-in": "fadeIn 0.4s ease-out",
        "fade-up": "fadeUp 0.5s ease-out",
        "scroll-x": "scrollX 35s linear infinite",
        pulse: "pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite",
      },
      keyframes: {
        fadeIn: {
          "0%": { opacity: "0" },
          "100%": { opacity: "1" },
        },
        fadeUp: {
          "0%": { opacity: "0", transform: "translateY(16px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
        scrollX: {
          "0%": { transform: "translateX(100%)" },
          "100%": { transform: "translateX(-100%)" },
        },
      },
      backgroundImage: {
        "gradient-primary": "linear-gradient(135deg, #002045, #1a3a5c)",
        "gradient-hero": "linear-gradient(135deg, #002045 0%, #1a3a5c 50%, #002045 100%)",
      },
      backdropBlur: {
        glass: "20px",
      },
    },
  },
  plugins: [require("@tailwindcss/typography")],
};

export default config;
