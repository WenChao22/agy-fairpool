import React from "react";
import { Composition } from "remotion";
import {
  PROMO_DURATION_IN_FRAMES,
  PROMO_FPS,
  PROMO_HEIGHT,
  PROMO_WIDTH,
  PromoVideo,
} from "./PromoVideo";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="AgyFairPoolPromo"
        component={PromoVideo}
        durationInFrames={PROMO_DURATION_IN_FRAMES}
        fps={PROMO_FPS}
        width={PROMO_WIDTH}
        height={PROMO_HEIGHT}
      />
    </>
  );
};
