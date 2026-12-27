import { PlaneIcon } from "./Aircraft";

/** Fixed night-sky backdrop: stars, drifting cloud banks and a distant airliner. CSS animations only. */
export function Sky() {
  return (
    <div className="sky" aria-hidden>
      <div className="stars" />
      <div className="stars-2" />
      <div className="distant-plane">
        <PlaneIcon className="w-full h-auto" color="#9fb0d6" />
        <span className="nav-blink absolute left-[46%] top-[8%] h-[3px] w-[3px] rounded-full bg-[#ff4d6d]" />
        <span className="nav-blink late absolute left-[46%] bottom-[8%] h-[3px] w-[3px] rounded-full bg-[#39e6b0]" />
      </div>
      <div className="cloud-band far" />
      <div className="cloud-band near" />
    </div>
  );
}
