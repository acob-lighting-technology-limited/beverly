/** Appliance stock operations and management view. Server data only; a failed load shows its reason. */
import { defineStore } from "pinia";
import { pueApi } from "../services/pue-api.js";

export const usePueOperationsStore = defineStore("pue-operations", {
  state: () => ({ data: {}, errors: {}, loading: {} }),
  actions: {
    async load(key, path, field = "items") {
      this.loading[key] = true;
      this.errors[key] = "";
      try {
        const response = await pueApi.opsGet(path);
        this.data[key] = field ? response[field] : response;
      } catch (error) {
        delete this.data[key];
        this.errors[key] = error.message;
      } finally {
        this.loading[key] = false;
      }
    },
    /** Writes throw so the form can show the server's reason. */
    async post(path, body) {
      return (await pueApi.opsPost(path, body)).item;
    }
  }
});
