// Generated from design/tokens.json by scripts/build_tokens.py. Do not edit.
export const tokens = {
  "color": {
    "light": {
      "page": "#e6ebe8",
      "plate": "#d5ddd9",
      "ink": "#121b17",
      "ink2": "#3f4c46",
      "ink3": "#526058",
      "rule": "#aebab4",
      "miss": "#a8123e",
      "mark": "#15608f"
    },
    "dark": {
      "page": "#191417",
      "plate": "#2a2226",
      "ink": "#ede4e8",
      "ink2": "#c0b3b9",
      "ink3": "#ad9fa7",
      "rule": "#51454b",
      "miss": "#ee6a88",
      "mark": "#5ba4d6"
    }
  },
  "font": {
    "estimate": "Averia Serif Libre",
    "measured": "Overpass"
  },
  "text": {
    "fine": {
      "size": 14,
      "line": 20
    },
    "small": {
      "size": 15,
      "line": 22
    },
    "body": {
      "size": 16,
      "line": 24
    },
    "lead": {
      "size": 18,
      "line": 26
    },
    "title": {
      "size": 24,
      "line": 30
    },
    "figure": {
      "size": 34,
      "line": 38
    }
  },
  "space": {
    "1": 4,
    "2": 8,
    "3": 12,
    "4": 16,
    "5": 24,
    "6": 32,
    "7": 48,
    "8": 80
  },
  "size": {
    "radius": 3,
    "target": 44
  },
  "motion": {
    "duration": {
      "press": 90,
      "quick": 140,
      "settle": 240,
      "develop": 700
    },
    "easing": {
      "out": [
        0.22,
        1,
        0.36,
        1
      ],
      "both": [
        0.4,
        0,
        0.2,
        1
      ]
    }
  }
} as const;
