// 'x y,x y' to [[x, y], [x, y]]
export const parse = s => s.split(',').map(p => p.split(' ').map(Number));
