import type { Config } from 'tailwindcss';

// The brand palette is not fixed here: every shade reads a CSS variable (see globals.css), and the
// variables come from the branding saved in the database. Changing the theme needs no rebuild.
export default {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: 'var(--brand-50)', 100: 'var(--brand-100)', 500: 'var(--brand-500)',
          600: 'var(--brand-600)', 700: 'var(--brand-700)', 900: 'var(--brand-900)',
        },
      },
    },
  },
  plugins: [],
} satisfies Config;
