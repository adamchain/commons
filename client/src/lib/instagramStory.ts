import { registerPlugin } from "@capacitor/core";

type InstagramStoryPlugin = {
  share: (opts: { image: string; url: string }) => Promise<void>;
};

export const InstagramStory = registerPlugin<InstagramStoryPlugin>("InstagramStory");
