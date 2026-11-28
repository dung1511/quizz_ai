// react-tikzjax imports PropTypes only for runtime metadata but omits it from its dependencies.
type Validator = (() => null) & { isRequired: () => null };

const validator: Validator = Object.assign(() => null, {
  isRequired: () => null,
});

export default {
  string: validator,
  func: validator,
};
