import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import { API_BASE_URL } from "./config";
import type {
  FamilyMember,
  FolderListResponse,
  GmailLabel,
  GmailPreviewResponse,
  GmailSourceDto,
  ItemsResponse,
  SelectFolderDto,
  Source,
  SourceType,
  SyncResponse,
  UpdateUserDto,
  UpsertMemberInput,
  User,
} from "@caredesk/shared";

function csrfToken(): string | undefined {
  const value = document.cookie
    .split("; ")
    .find((cookie) => cookie.startsWith("caredesk_csrf="))
    ?.split("=")
    .slice(1)
    .join("=");
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

export const careDeskApi = createApi({
  reducerPath: "careDeskApi",
  baseQuery: fetchBaseQuery({
    baseUrl: API_BASE_URL,
    credentials: "include",
    prepareHeaders: (headers) => {
      const token = csrfToken();
      if (token) headers.set("X-CSRF-Token", token);
      headers.set("Accept", "application/json");
      return headers;
    },
  }),
  tagTypes: ["Me", "Family", "Sources", "Items"],
  endpoints: (builder) => ({
    getMe: builder.query<User, void>({
      query: () => "/users/me",
      providesTags: ["Me"],
    }),
    updateMe: builder.mutation<User, UpdateUserDto>({
      query: (body) => ({ url: "/users/me", method: "PATCH", body }),
      invalidatesTags: ["Me"],
    }),
    deleteMe: builder.mutation<void, void>({
      query: () => ({ url: "/users/me", method: "DELETE" }),
    }),
    logout: builder.mutation<void, void>({
      query: () => ({ url: "/auth/logout", method: "POST" }),
    }),
    getFamily: builder.query<FamilyMember[], void>({
      query: () => "/family",
      providesTags: ["Family"],
    }),
    upsertMember: builder.mutation<FamilyMember, UpsertMemberInput>({
      query: (body) => ({ url: "/family", method: "POST", body }),
      invalidatesTags: ["Family"],
    }),
    deleteMember: builder.mutation<void, string>({
      query: (id) => ({
        url: `/family/${encodeURIComponent(id)}`,
        method: "DELETE",
      }),
      invalidatesTags: ["Family"],
    }),
    getFolders: builder.query<
      FolderListResponse,
      { parentId?: string; q?: string; pageToken?: string }
    >({ query: (params) => ({ url: "/drive/folders", params }) }),
    selectFolder: builder.mutation<Source, SelectFolderDto>({
      query: (body) => ({ url: "/sources/drive", method: "POST", body }),
      invalidatesTags: ["Sources", "Items"],
    }),
    getLabels: builder.query<{ labels: GmailLabel[] }, void>({
      query: () => "/gmail/labels",
    }),
    previewGmail: builder.query<
      GmailPreviewResponse,
      { query: string; labelId?: string; pageToken?: string }
    >({ query: (params) => ({ url: "/gmail/preview", params }) }),
    selectGmail: builder.mutation<Source, GmailSourceDto>({
      query: (body) => ({ url: "/sources/gmail", method: "POST", body }),
      invalidatesTags: ["Sources", "Items"],
    }),
    getSources: builder.query<Source[], void>({
      query: () => "/sources",
      providesTags: ["Sources"],
    }),
    syncSource: builder.mutation<
      SyncResponse,
      { sourceId: string; pageToken?: string }
    >({
      query: ({ sourceId, pageToken }) => ({
        url: `/sources/${encodeURIComponent(sourceId)}/sync`,
        method: "POST",
        body: pageToken ? { pageToken } : {},
      }),
      invalidatesTags: ["Sources", "Items"],
    }),
    getItems: builder.query<
      ItemsResponse,
      { sourceType?: SourceType; page?: number; pageSize?: number }
    >({
      query: (params) => ({ url: "/items", params }),
      providesTags: ["Items"],
    }),
  }),
});

export const {
  useGetMeQuery,
  useUpdateMeMutation,
  useDeleteMeMutation,
  useLogoutMutation,
  useGetFamilyQuery,
  useUpsertMemberMutation,
  useDeleteMemberMutation,
  useGetFoldersQuery,
  useSelectFolderMutation,
  useGetLabelsQuery,
  usePreviewGmailQuery,
  useLazyPreviewGmailQuery,
  useSelectGmailMutation,
  useGetSourcesQuery,
  useSyncSourceMutation,
  useGetItemsQuery,
} = careDeskApi;
