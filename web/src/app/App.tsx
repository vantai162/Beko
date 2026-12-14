import { BrowserRouter, Route, Routes } from "react-router";

import { AppProviders } from "~/app/AppProviders";
import { HomePage } from "~/app/HomePage";
import { AwayPlayerWorkspace } from "~/modules/player/components/AwayPlayerWorkspace";

export function App() {
  return (
    <AppProviders>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/away" element={<AwayPlayerWorkspace />} />
        </Routes>
      </BrowserRouter>
    </AppProviders>
  );
}
