# Setting up the cloud computers

A cloud computer is a private Linux desktop with Chrome, one per user. Without this setup, BolBhai offers only the user's own devices.

1. In a region that has Azure Container Apps Sandboxes, create a resource group and a sandbox group (`Microsoft.App/sandboxGroups`).
2. Give your own login the role *Container Apps SandboxGroup Data Owner* on that group and run `node cloud/build-image.mjs`. It prints the image id.
3. Create a user-assigned managed identity with the same role on that group only. Add a federated credential: issuer = the app's public address (`APP_URL`), subject = `bolbhai-server`, audience = `api://AzureADTokenExchange`.
4. Set these on the server and restart it:

| Variable | Value |
|---|---|
| `AZURE_SANDBOX_ENDPOINT` | `https://management.<region>.azuredevcompute.io` |
| `AZURE_SANDBOX_GROUP` | `/subscriptions/…/resourceGroups/…/sandboxGroups/…` |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` | Tenant, and client id of the managed identity |
| `CLOUD_IMAGE_ID` | From step 2 |

On a developer PC, set `AZURE_USE_CLI=1` instead of the client id to use the signed-in `az` command.

The limits (60 minutes a day per user, 50 hours a month together, 5 at once) are constants at the top of `server/src/services/cloudComputer.js`. After changing `JWT_SECRET`, running cloud computers have to be erased and started again.
