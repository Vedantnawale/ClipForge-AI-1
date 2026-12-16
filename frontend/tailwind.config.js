import daisyui from 'daisyui';

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'] },
    },
  },
  plugins: [daisyui],
  daisyui: {
    logs: false,
    themes: [
      {
        clipforge: {
          primary: '#7c5cff',
          'primary-content': '#ffffff',
          secondary: '#22d3ee',
          accent: '#f472b6',
          neutral: '#1b1f2a',
          'base-100': '#0f1117',
          'base-200': '#161a23',
          'base-300': '#1f2430',
          'base-content': '#e5e7eb',
          info: '#38bdf8',
          success: '#34d399',
          warning: '#fbbf24',
          error: '#f87171',
          '--rounded-box': '0.9rem',
          '--rounded-btn': '0.6rem',
        },
      },
      {
        clipforgeLight: {
          primary: '#6d4cff',
          'primary-content': '#ffffff',
          secondary: '#0891b2',
          accent: '#db2777',
          neutral: '#1f2937',
          'base-100': '#ffffff',
          'base-200': '#f4f5f9',
          'base-300': '#e5e7ef',
          'base-content': '#111827',
          info: '#0284c7',
          success: '#059669',
          warning: '#d97706',
          error: '#dc2626',
          '--rounded-box': '0.9rem',
          '--rounded-btn': '0.6rem',
        },
      },
    ],
  },
};
