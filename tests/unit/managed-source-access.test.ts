import { requireOperatorRole } from '../../server/utils/managedSourceAccess'

describe('managed source access', () => {
  it.each([undefined, 'Argus.Operator', [], ['argus.operator'], ['Argus.Operator.Read']])(
    'rejects a missing, malformed or different role (%#)',
    (roles) => {
      expect(() => {
        requireOperatorRole('Argus.Operator', { roles })
      }).toThrow(expect.objectContaining({ statusCode: 403 }))
    },
  )

  it('requires an exact role value and rejects a session without claims', () => {
    expect(() => {
      requireOperatorRole('Argus.Operator', { roles: ['Reader', 'Argus.Operator'] })
    }).not.toThrow()
    expect(() => {
      requireOperatorRole('Argus.Operator', undefined)
    }).toThrow(expect.objectContaining({ statusCode: 403 }))
  })

  it('keeps login-only access for existing installations without a configured role', () => {
    expect(() => {
      requireOperatorRole('', undefined)
    }).not.toThrow()
  })
})
