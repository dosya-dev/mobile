/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{js,jsx,ts,tsx}", "./src/**/*.{js,jsx,ts,tsx}"],
  presets: [require("nativewind/preset")],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        background: "rgb(var(--bg) / <alpha-value>)",
        foreground: "rgb(var(--fg) / <alpha-value>)",
        card: "rgb(var(--card) / <alpha-value>)",
        "card-foreground": "rgb(var(--card-fg) / <alpha-value>)",
        primary: "rgb(var(--primary) / <alpha-value>)",
        "primary-foreground": "rgb(var(--primary-fg) / <alpha-value>)",
        "primary-text": "rgb(var(--primary-text) / <alpha-value>)",
        secondary: "rgb(var(--secondary) / <alpha-value>)",
        "secondary-foreground": "rgb(var(--secondary-fg) / <alpha-value>)",
        muted: "rgb(var(--muted) / <alpha-value>)",
        "muted-foreground": "rgb(var(--muted-fg) / <alpha-value>)",
        accent: "rgb(var(--accent) / <alpha-value>)",
        "accent-foreground": "rgb(var(--accent-fg) / <alpha-value>)",
        brand: "rgb(var(--brand) / <alpha-value>)",
        "brand-hover": "rgb(var(--brand-hover) / <alpha-value>)",
        "brand-foreground": "rgb(var(--brand-fg) / <alpha-value>)",
        "brand-text": "rgb(var(--brand-text) / <alpha-value>)",
        destructive: "rgb(var(--destructive) / <alpha-value>)",
        "destructive-foreground": "rgb(var(--destructive-fg) / <alpha-value>)",
        border: "rgb(var(--border) / <alpha-value>)",
        input: "rgb(var(--input) / <alpha-value>)",
        "input-border": "rgb(var(--input-border) / <alpha-value>)",
        ring: "rgb(var(--ring) / <alpha-value>)",
      },
      // `text-primary` is primary drawn as text, which in Amber light needs a darker
      // bronze than the gold fill (bg-primary, border-primary) to reach 4.5:1. Pointing
      // the text utility at its own token fixes every call site at once.
      textColor: {
        primary: "rgb(var(--primary-text) / <alpha-value>)",
      },
      borderRadius: { DEFAULT: "12px", lg: "12px", md: "10px", sm: "8px" },
    },
  },
  plugins: [],
};
