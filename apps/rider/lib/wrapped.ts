import { Platform, Share } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Directory, File, Paths } from "expo-file-system";
import * as WebBrowser from "expo-web-browser";
import { WRAPPED_PATH, type WrappedResponse, type WrappedShareLinks } from "@rida/shared";
import { api, useAuth } from "@rida/mobile-shared";

/**
 * CampusRide Wrapped in the rider app: the server's answer (GET /me/wrapped,
 * services/wrapped), and sharing the card.
 *
 * Shown only when the server says it's on AND this rider has a story. Any
 * failure (no network, an older server without the route) means no Wrapped:
 * nothing on Home, nothing on Account.
 */

export const wrappedQueryKey = ["wrapped", "mine"] as const;

export async function getMyWrapped(): Promise<WrappedResponse> {
  const res = await api.get<WrappedResponse>(WRAPPED_PATH);
  return res.data;
}

/** The story when there is one to show, else null. */
export function useMyWrapped() {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: wrappedQueryKey,
    queryFn: getMyWrapped,
    enabled: user?.role === "RIDER",
    staleTime: 10 * 60 * 1000,
    retry: 1,
  });
  const data = query.data;
  const ready = data && data.enabled && data.story ? data : null;
  return { wrapped: ready, isLoading: query.isLoading };
}

/**
 * Shares the card. iOS: the picture itself (downloaded first), through the
 * share sheet, which also offers Save Image. Android's share sheet in React
 * Native shares text only, so it shares the link to a page whose preview is
 * the card (chat apps show the picture). Returns false if it couldn't.
 */
export async function shareWrapped(links: WrappedShareLinks, firstName: string): Promise<boolean> {
  const message = `${firstName ? `${firstName}'s` : "My"} CampusRide Wrapped`;
  try {
    if (Platform.OS === "ios") {
      const target = new File(new Directory(Paths.cache), "campusride-wrapped.png");
      if (target.exists) target.delete();
      const file = await File.downloadFileAsync(links.imageUrl, target);
      await Share.share({ url: file.uri });
    } else {
      await Share.share({ message: `${message} 🚗 ${links.pageUrl}`, title: message });
    }
    return true;
  } catch {
    return false;
  }
}

/** Android: the card's page in the browser, where a long press saves the picture. */
export function openWrappedImage(links: WrappedShareLinks): void {
  void WebBrowser.openBrowserAsync(links.pageUrl).catch(() => undefined);
}
