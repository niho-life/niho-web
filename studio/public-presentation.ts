import { initializeSitePresentation } from "../src/presentation-runtime.js";

initializeSitePresentation(document, { externalInstagramFrame: true, loadCmsMap: (url) => import(url) });
