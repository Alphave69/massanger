import { Lock, Users, Volume2 } from 'lucide-react'
import type { Channel, Guild } from '../../lib/api'
import { can, isPrivateChannel } from '../../lib/perms'
import { ui, useUi } from '../../lib/ui'
import { BackButton } from '../ChatView'
import { VoiceStage } from './VoiceStage'
import { MembersChip, PingChip } from '../HeadChips'

/** Середина экрана, когда открыт голосовой канал сервера */
export function VoiceChannelView({ guild, channel }: { guild: Guild; channel: Channel }) {
  const asideOpen = useUi((s) => s.asideOpen)
  return (
    <section className="main panel glow">
      <header className="main__head">
        <BackButton />
        <div className="main__title">
          <span className="hash-tile">
            <Volume2 size={17} />
          </span>
          <h2 className="truncate">{channel.name}</h2>
          {isPrivateChannel(guild, channel) && (
            <span className="main__lock" data-tip="Приватный канал">
              <Lock size={14} />
            </span>
          )}
          <span className="main__sub">
            голосовой канал · {guild.name}
            {!can(guild, 'CONNECT', channel.id) && ' · только просмотр'}
          </span>
        </div>
        <div className="main__actions">
          <span className="main__chips">
            <PingChip roomId={channel.id} />
            <MembersChip guild={guild} />
          </span>
          <button className={`icon-btn${asideOpen ? ' is-active' : ''}`} onClick={ui.toggleAside} data-tip="Участники">
            <Users size={19} />
          </button>
        </div>
      </header>
      <VoiceStage roomId={channel.id} variant="channel" />
    </section>
  )
}
