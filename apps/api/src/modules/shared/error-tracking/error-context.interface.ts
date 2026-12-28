/** Sent as is. Only fixed names and IDs: never a URL, input, header or error message. */
export interface ErrorContext {
  method?: string;
  route?: string;
  queue?: string;
  job?: string;
  userId?: string;
}
