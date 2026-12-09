// The gallery of the Artefatos module, the Board and the file viewer panel are React.lazy chunks. The first test of a file
// that needs one pays its cold import (the whole tab module graph), which can outlast the default
// findBy timeout and fail that test depending on which test happens to run first. Importing the
// modules up front (in a beforeAll) moves that cost out of the test bodies and into the hook, which
// keeps the assertions and their timeouts untouched. Vitest shares the module cache between this
// import and the one React.lazy does, so the lazy load then resolves from cache.
//
// Warm only the chunk the file really loads: a file that vi.mock()s a tab module to fail must not
// warm that one (the import would throw), and doing so would also defeat the failure it simulates.
export const warmArtifactsChunk = () => import('../layouts/v3/modules/artifacts/ArtifactsTab.jsx')
export const warmBoardChunk = () => import('../layouts/v3/modules/board/BoardTab.jsx')
export const warmViewerPanelChunk = () => import('../layouts/v3/modules/viewer/ViewerPanel.jsx')
