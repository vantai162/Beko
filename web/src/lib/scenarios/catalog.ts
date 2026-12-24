import scenariosMarkdown from "../../../../docs/scenarios.md?raw";
import { parseForecastGuidance, parseScenariosMarkdown } from "~/lib/scenarios/scenarios";

// Nguồn duy nhất của thẻ pros/cons và lý do khoá Delivery Mode trên UI (#35): đọc trực tiếp docs/scenarios.md,
// không viết cứng nội dung trong component React.
export const SCENARIOS_CATALOG = parseScenariosMarkdown(scenariosMarkdown);
export const FORECAST_GUIDANCE = parseForecastGuidance(scenariosMarkdown);
