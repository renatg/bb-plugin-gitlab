import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./src/server/hostContract";
import { executeHttpGet } from "./src/server/httpGet";

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    httpGet: ({ url, headers }, context) =>
      executeHttpGet(url, headers, fetch, context.signal),
  },
});