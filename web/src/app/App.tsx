import { BrowserRouter, Route, Routes } from "react-router";

import { AppProviders } from "~/app/AppProviders";
import { HomePage } from "~/app/HomePage";
import { RoomPlaybackPage } from "~/modules/playback/components/RoomPlaybackPage";
import { AwayPlayerWorkspace } from "~/modules/player/components/AwayPlayerWorkspace";
import { LibraryPage } from "~/modules/library/components/LibraryPage";

export function App() {
  return (
    <AppProviders>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/away" element={<AwayPlayerWorkspace />} />
          <Route path="/rooms/:inviteCode" element={<RoomPlaybackPage />} />
          <Route path="/library" element={<LibraryPage />} />
        </Routes>
      </BrowserRouter>
    </AppProviders>
  );
}
