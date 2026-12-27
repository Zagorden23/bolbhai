import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Clock, CloudRain, CloudSun, Copy, Download, Droplets, ExternalLink, FileText, MapPin, Play, Wind } from 'lucide-react';
import { heldDevice } from '../lib/deviceControl.js';
import { copyText } from '../lib/utils.js';

const outside = { target: '_blank', rel: 'noopener noreferrer' };
const safeHref = (url) => (typeof url === 'string' && /^(https?:\/\/|\/api\/)/i.test(url.trim()) ? url.trim() : '#');

/** A song or video. `live`: the user has just asked for it, so it starts by itself where the browser allows that. */
function Video({ videos, live }) {
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(live && heldDevice().kind === 'computer');
  const [refused, setRefused] = useState('');
  const frame = useRef(null);
  const video = videos[at] || videos[0];
  const inPage = video.embed && refused !== video.id;
  // YouTube's player tells the page around it when it may not show a video there. The picture then leads to YouTube itself.
  useEffect(() => {
    const heard = (e) => {
      if (frame.current && e.source === frame.current.contentWindow && String(e.data).includes('"event":"onError"')) setRefused(video.id);
    };
    window.addEventListener('message', heard);
    return () => window.removeEventListener('message', heard);
  }, [video.id]);
  const onIphone = heldDevice().os === 'ios';
  const picture = (
    <>
      <img src={`https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`} alt="" loading="lazy" />
      <span className="found-play">
        <Play size={24} fill="currentColor" />
      </span>
    </>
  );
  return (
    <div className="found found-video">
      <div className="found-screen">
        {!inPage ? (
          <a href={safeHref(video.link)} {...outside} aria-label={`Play ${video.title} on YouTube`}>
            {picture}
          </a>
        ) : playing ? (
          <iframe
            key={video.id}
            ref={frame}
            src={`https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`}
            onLoad={() => frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: video.id, channel: 'widget' }), '*')}
            title={video.title}
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        ) : (
          <button type="button" onClick={() => setPlaying(true)} aria-label={`Play ${video.title}`}>
            {picture}
          </button>
        )}
      </div>
      <div className="found-words">
        <strong className="found-title">{video.title}</strong>
        <span className="found-about">{video.channel}</span>
        {refused === video.id ? (
          <span className="found-about" role="status">
            YouTube does not play this one here. Tap the picture or the button to play it on YouTube.
          </span>
        ) : null}
        <div className="found-actions">
          {/* Only a tap may start an app. youtube:// goes straight into the app, without a question from Safari. */}
          <a className="btn btn-artifact-open" {...(onIphone ? { href: `youtube://www.youtube.com/watch?v=${video.id}` } : { href: safeHref(video.link), ...outside })}>
            <Play size={14} /> {heldDevice().kind === 'computer' ? 'Open on YouTube' : 'Open in the YouTube app'}
          </a>
          {onIphone ? (
            <a className="found-link" href={safeHref(video.link)} {...outside}>
              In the browser <ExternalLink size={12} />
            </a>
          ) : null}
        </div>
        {videos.length > 1 ? (
          <details className="found-others">
            <summary>Not the right one?</summary>
            {videos.map((other, i) =>
              i === at ? null : (
                <button key={other.id} type="button" onClick={() => setAt(i)}>
                  {other.title}
                  {other.channel ? ` · ${other.channel}` : ''}
                </button>
              ),
            )}
          </details>
        ) : null}
      </div>
    </div>
  );
}

/** Clean meteorological card for current conditions, local clock, and multi-day forecast. */
function WeatherCard({ weather }) {
  const cur = weather.current || {};
  const days = Array.isArray(weather.forecast) ? weather.forecast : [];
  return (
    <div className="found found-weather">
      <div className="weather-top">
        <div className="weather-place">
          <span className="weather-loc">
            <MapPin size={13} aria-hidden="true" />
            <strong>{weather.location}</strong>
          </span>
          {weather.localTime ? (
            <span className="weather-clock">
              <Clock size={12} aria-hidden="true" />
              {weather.localTime}
            </span>
          ) : null}
        </div>
        <div className="weather-now">
          <span className="weather-temp">
            {cur.tempC != null ? `${Math.round(cur.tempC)}°` : '—'}
          </span>
          <div className="weather-cond">
            <strong>{cur.condition || 'Live weather'}</strong>
            <span>
              {cur.feelsLikeC != null ? `Feels ${Math.round(cur.feelsLikeC)}°C` : ''}
            </span>
          </div>
        </div>
      </div>
      <div className="weather-metrics">
        {cur.humidityPct != null ? (
          <span>
            <Droplets size={12} aria-hidden="true" /> {Math.round(cur.humidityPct)}% humidity
          </span>
        ) : null}
        {cur.windKmh != null ? (
          <span>
            <Wind size={12} aria-hidden="true" /> {Math.round(cur.windKmh)} km/h
          </span>
        ) : null}
        {cur.precipitationMm > 0 ? (
          <span>
            <CloudRain size={12} aria-hidden="true" /> {cur.precipitationMm} mm
          </span>
        ) : null}
        {weather.airQuality?.usAqi != null ? (
          <span>
            AQI {weather.airQuality.usAqi} ({weather.airQuality.category})
          </span>
        ) : null}
        {weather.timezone ? (
          <span className="weather-tz">
            <CloudSun size={12} aria-hidden="true" /> {weather.timezone}
          </span>
        ) : null}
      </div>
      {days.length ? (
        <div className="weather-days">
          {days.slice(0, 5).map((d) => (
            <div key={d.date} className="weather-day">
              <span className="weather-day-name">{d.day}</span>
              <span className="weather-day-cond">{d.condition}</span>
              <span className="weather-day-range">
                <strong>{d.maxC != null ? `${Math.round(d.maxC)}°` : '—'}</strong>
                <span>{d.minC != null ? `${Math.round(d.minC)}°` : '—'}</span>
              </span>
              {d.rainChancePct != null ? <span className="weather-day-rain">{d.rainChancePct}% rain</span> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** What BolBhai found for the user: papers, files, web pages, weather or a video, with everything one tap away. `short`: one list of several. */
export default function Found({ display, live = false, pages = false, short = false }) {
  const [copied, setCopied] = useState(false);
  const [all, setAll] = useState(false);
  if (display.weather) return <WeatherCard weather={display.weather} />;
  if (display.videos?.length) {
    return (
      <>
        {display.song?.title ? (
          <div className="found-about" style={{ marginBottom: 6 }}>
            <strong>{display.song.title}</strong>
            {display.song.artist ? ` — ${display.song.artist}` : ''}
            {display.song.album ? ` (${display.song.album}${display.song.year ? `, ${display.song.year}` : ''})` : ''}
          </div>
        ) : null}
        <Video videos={display.videos} live={live} />
      </>
    );
  }
  const items = [display.papers, display.files, pages && display.sources?.slice(0, 4).map((s) => ({ ...s, link: s.url }))].find(Array.isArray);
  if (!items?.length) return null;
  const first = short ? 3 : 10;
  const shown = all || items.length <= first + 1 ? items : items.slice(0, first);

  const about = (item) =>
    [item.authors, item.journal, item.year, item.type, item.size, item.site || item.source, item.cited ? `cited ${item.cited.toLocaleString()} times` : '', item.not_checked || item.link_note ? 'link not checked' : '']
      .filter(Boolean)
      .join(' · ');
  const copy = async () => {
    if (!(await copyText(items.map((item, i) => `${i + 1}. ${item.title}\n${about(item)}\n${item.link}`).join('\n\n')))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="found">
      <ol>
        {shown.map((item, idx) => (
          <li key={`${item.link || item.title || 'item'}-${idx}`}>
            <a className="found-title" href={safeHref(item.link)} {...outside}>
              {item.title}&nbsp;<ExternalLink size={12} aria-hidden="true" />
            </a>
            <span className="found-about">{about(item)}</span>
            {item.save || item.pdf ? (
              <div className="found-actions">
                {item.save ? (
                  <a className="btn btn-artifact-open" href={safeHref(item.save)}>
                    <Download size={14} /> Download
                  </a>
                ) : (
                  <a className="found-link" href={safeHref(item.pdf)} {...outside}>
                    <FileText size={13} /> Free PDF
                  </a>
                )}
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      <div className="found-actions">
        {shown.length < items.length ? (
          <button type="button" className="msg-mini-btn" onClick={() => setAll(true)}>
            <ChevronDown size={13} /> Show all {items.length}
          </button>
        ) : null}
        <button type="button" className="msg-mini-btn" onClick={copy}>
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy the list with links'}
        </button>
      </div>
    </div>
  );
}
