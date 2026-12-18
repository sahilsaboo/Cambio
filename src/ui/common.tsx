import type { Person } from './person'

export function Logo({ dark = false }: { dark?: boolean }) {
  return (
    <div className={`logo ${dark ? 'logo--dark' : ''}`} aria-label="Cambio home">
      <span className="logo-mark"><span>C</span></span>
      <span>CAMBIO</span>
    </div>
  )
}

export function Avatar({ person, small = false }: { person: Person; small?: boolean }) {
  return (
    <span className={`avatar ${small ? 'avatar--small' : ''}`} style={{ background: person.color }}>
      {person.initial}
    </span>
  )
}
