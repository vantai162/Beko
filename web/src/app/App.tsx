import { BrowserRouter, Route, Routes } from "react-router";

import { AppProviders } from "~/app/AppProviders";
import { HomePage } from "~/app/HomePage";

export function App() {
  return (
    <AppProviders>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<HomePage />} />
        </Routes>
      </BrowserRouter>
    </AppProviders>
  );
}
