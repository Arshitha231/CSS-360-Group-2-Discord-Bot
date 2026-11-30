// Reads a public Spotify playlist without the Spotify API.
// Spotify's official API no longer returns tracks for playlists you don't own,
// so we read the public embed page instead (the same page used for website embeds).
// This is unofficial: if Spotify changes the page, fetchSpotifyPlaylist may need updating.
//
// This file does NOT talk to iTunes. Songs are matched on iTunes later,

const PLAYLIST_ID_REGEX =
  /(?:open\.spotify\.com\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?playlist\/|spotify:playlist:)([A-Za-z0-9]{22})/i;

// Accepts links like:
//   https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc
//   https://open.spotify.com/intl-de/playlist/37i9dQZF1DXcBWIGoYBM5M
//   spotify:playlist:37i9dQZF1DXcBWIGoYBM5M
export function parseSpotifyPlaylistId(input) {
  const match = input.match(PLAYLIST_ID_REGEX);
  return match ? match[1] : null;
}

function cleanText(text) {
  return (text || "").replace(/\u00a0/g, " ").trim();
}

// Returns { name, owner, tracks: [{ title, artist }] }
export async function fetchSpotifyPlaylist(playlistId) {
  const response = await fetch(
    `https://open.spotify.com/embed/playlist/${playlistId}`,
    {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
      },
    }
  );

  if (response.status === 404) {
    throw new Error("PLAYLIST_NOT_FOUND");
  }

  if (!response.ok) {
    throw new Error(`Spotify returned status ${response.status}`);
  }

  const html = await response.text();
  const scriptMatch = html.match(
    /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/
  );

  if (!scriptMatch) {
    throw new Error("Couldn't find playlist data on the Spotify page.");
  }

  const pageData = JSON.parse(scriptMatch[1]);
  const entity = pageData?.props?.pageProps?.state?.data?.entity;

  if (!entity || !Array.isArray(entity.trackList)) {
    throw new Error("Spotify page format changed; playlist data not found.");
  }

  const tracks = entity.trackList
    // Skip podcast episodes, keep songs
    .filter((item) => !item.entityType || item.entityType === "track")
    .map((item) => ({
      title: cleanText(item.title),
      artist: cleanText(item.subtitle),
      
    }))
    .filter((track) => track.title);

  return {
    name: cleanText(entity.name || entity.title) || "Spotify Playlist",
    owner: cleanText(entity.subtitle),
    tracks,
  };
}
