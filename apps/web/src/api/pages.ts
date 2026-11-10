import type { PageDetailDto, PageDto } from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type Page = PageDto;
export type PageDetail = PageDetailDto;

const path = (name: string) => `/pages/${encodeURIComponent(name)}`;

export const listPages = async () => (await request<{ items: Page[] }>("/pages")).items;
export const getPage = (name: string) => request<PageDetail>(path(name));
export const publishPage = (name: string, version: number) =>
  request<PageDetail>(`${path(name)}/deploys/${version}/publish`, { method: "POST" });
export const unpublishPage = (name: string) =>
  request<PageDetail>(`${path(name)}/unpublish`, { method: "POST" });
export const deletePage = (name: string) =>
  request<void>(path(name), { method: "DELETE", body: { confirmName: name } });

export const usePages = () => useSpaceQuery(["pages"], listPages);
export const usePage = (name: string) =>
  useSpaceQuery(["pages", name], () => getPage(name), name !== "");

export function usePublishPage() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ name, version }: { name: string; version: number }) =>
      publishPage(name, version),
    onSuccess: () => invalidate("pages"),
  });
}

export function useUnpublishPage() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: unpublishPage, onSuccess: () => invalidate("pages") });
}

export function useDeletePage() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deletePage, onSuccess: () => invalidate("pages") });
}
