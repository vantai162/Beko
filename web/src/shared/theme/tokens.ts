import { theme, type ThemeConfig } from "antd";
import type { CSSProperties } from "react";

export const palette = {
  background: "#0e1526",
  surface: "#172036",
  surfaceRaised: "#212d4a",
  line: "#ffffff1a",
  text: "#f3f1ec",
  textMuted: "#a3aec7",
  textDisabled: "#6b7694",
  accent: "#f0845c",
  onAccent: "#1d0f08",
  danger: "#e5675a",
} as const;

// Viewer drift on the dashboard: within the dead zone, adjusting, beyond the jump threshold.
export const syncColors = {
  ok: "#5cc8a6",
  adjusting: "#e9b44c",
  off: palette.danger,
} as const;

export const fonts = {
  sans: '"Inter", "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif',
  mono: 'ui-monospace, "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
} as const;

// Delays and offsets change every frame; fixed-width digits keep them from jittering.
export const tabularNums: CSSProperties = { fontVariantNumeric: "tabular-nums" };

export const antdTheme: ThemeConfig = {
  algorithm: theme.darkAlgorithm,
  token: {
    colorPrimary: palette.accent,
    colorError: palette.danger,
    colorSuccess: syncColors.ok,
    colorWarning: syncColors.adjusting,
    colorBgBase: palette.background,
    colorBgLayout: palette.background,
    colorBgContainer: palette.surface,
    colorBgElevated: palette.surfaceRaised,
    colorBorder: palette.line,
    colorBorderSecondary: palette.line,
    colorText: palette.text,
    colorTextSecondary: palette.textMuted,
    colorTextDisabled: palette.textDisabled,
    fontFamily: fonts.sans,
    fontFamilyCode: fonts.mono,
    borderRadiusSM: 6,
    borderRadius: 10,
    borderRadiusLG: 16,
  },
  components: {
    Button: { primaryColor: palette.onAccent },
  },
};
