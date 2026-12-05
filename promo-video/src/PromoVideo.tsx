import React from "react";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import { Scene1Pain } from "./Scene1Pain";
import { Scene2Reveal } from "./Scene2Reveal";
import { Scene3Conservation } from "./Scene3Conservation";
import { Scene4AntiCheat } from "./Scene4AntiCheat";
import { Scene5CTA } from "./Scene5CTA";

// Total duration = 180 + 210 + 255 + 255 + 240 - 4 * 15 = 1080 frames (36.0s @ 30fps)
export const PROMO_DURATION_IN_FRAMES = 1080;
export const PROMO_FPS = 30;
export const PROMO_WIDTH = 1920;
export const PROMO_HEIGHT = 1080;

export const PromoVideo: React.FC = () => {
  return (
    <TransitionSeries>
      <TransitionSeries.Sequence name="PainPoint" durationInFrames={180}>
        <Scene1Pain />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={fade()}
        timing={linearTiming({ durationInFrames: 15 })}
      />
      <TransitionSeries.Sequence name="ProductReveal" durationInFrames={210}>
        <Scene2Reveal />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={fade()}
        timing={linearTiming({ durationInFrames: 15 })}
      />
      <TransitionSeries.Sequence name="ConservationLedger" durationInFrames={255}>
        <Scene3Conservation />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={fade()}
        timing={linearTiming({ durationInFrames: 15 })}
      />
      <TransitionSeries.Sequence name="AntiCheatProof" durationInFrames={255}>
        <Scene4AntiCheat />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={fade()}
        timing={linearTiming({ durationInFrames: 15 })}
      />
      <TransitionSeries.Sequence name="CallToAction" durationInFrames={240}>
        <Scene5CTA />
      </TransitionSeries.Sequence>
    </TransitionSeries>
  );
};
