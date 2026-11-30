import React from 'react'
import { Composition } from 'remotion'
import { DeveloperLaunchSample } from './Sample'
import timeline from '../timeline.json'

export const Root = () => (
  <>
    <Composition
      id="DeveloperLaunchSample"
      component={DeveloperLaunchSample}
      width={1920}
      height={1080}
      fps={timeline.fps}
      durationInFrames={Math.ceil(timeline.duration * timeline.fps)}
    />
  </>
)
