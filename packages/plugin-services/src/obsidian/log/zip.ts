import { strToU8, zipSync } from "fflate";

export const zipLog = (name: string, text: string) =>
  zipSync({ [name]: strToU8(text) });
