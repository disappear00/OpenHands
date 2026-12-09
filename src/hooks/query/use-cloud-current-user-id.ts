/** Local Agent Server has no Cloud organization membership identity. */
export function useCloudCurrentUserId(): Record<
  string,
  { isLoading: boolean; userId: string | null }
> {
  return {};
}
