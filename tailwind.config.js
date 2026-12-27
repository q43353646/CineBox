/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './src/renderer/index.html',
    './src/renderer/src/**/*.{vue,js,ts,jsx,tsx}'
  ],
  theme: {
    extend: {
      colors: {
        surface: {
          bg: 'rgb(var(--cb-bg) / <alpha-value>)',
          panel: 'rgb(var(--cb-panel) / <alpha-value>)',
          card: 'rgb(var(--cb-card) / <alpha-value>)',
          subtle: 'rgb(var(--cb-subtle) / <alpha-value>)',
          hover: 'rgb(var(--cb-hover) / <alpha-value>)',
          border: 'rgb(var(--cb-border) / <alpha-value>)'
        },
        ink: {
          DEFAULT: 'rgb(var(--cb-text) / <alpha-value>)',
          muted: 'rgb(var(--cb-text-muted) / <alpha-value>)',
          faint: 'rgb(var(--cb-text-faint) / <alpha-value>)'
        },
        brand: {
          DEFAULT: 'rgb(var(--cb-accent) / <alpha-value>)',
          hover: 'rgb(var(--cb-accent-hover) / <alpha-value>)',
          soft: 'rgb(var(--cb-accent-soft) / <alpha-value>)',
          softText: 'rgb(var(--cb-accent-soft-text) / <alpha-value>)',
          gold: 'rgb(var(--cb-gold) / <alpha-value>)'
        }
      },
      fontFamily: {
        sans: ['"Microsoft YaHei UI"', '"Segoe UI"', 'system-ui', 'sans-serif']
      },
      boxShadow: {
        soft: '0 4px 20px -4px rgba(15, 35, 22, 0.08), 0 1px 4px rgba(15, 35, 22, 0.04)',
        elevated: '0 12px 32px -8px rgba(15, 35, 22, 0.16), 0 2px 8px rgba(15, 35, 22, 0.06)'
      }
    }
  },
  plugins: []
}
