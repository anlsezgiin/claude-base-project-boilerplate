// Starts error tracking before the app code loads. Must stay right after load-env in main.ts and migrate.ts.
import { initErrorTracking } from './modules/shared/error-tracking/error-tracking';

initErrorTracking();
