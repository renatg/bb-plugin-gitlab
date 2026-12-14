import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { DeployPanel } from "@/src/app/panel";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "deploy",
    title: "Deploy",
    icon: "UploadCloud",
    path: "deploy",
    component: DeployPanel,
  });
});