import { App as AntApp, ConfigProvider } from "antd";
import viVN from "antd/locale/vi_VN";
import type { ReactNode } from "react";

import { antdTheme } from "~/shared/theme/tokens";

type AppProvidersProps = {
  children: ReactNode;
};

export function AppProviders({ children }: AppProvidersProps) {
  return (
    <ConfigProvider theme={antdTheme} locale={viVN}>
      <AntApp>{children}</AntApp>
    </ConfigProvider>
  );
}
