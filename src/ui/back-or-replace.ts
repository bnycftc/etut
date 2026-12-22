import { router } from 'expo-router';

export function backOrReplace(fallback: '/' | '/hatirlaticilar' = '/'): void {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}
